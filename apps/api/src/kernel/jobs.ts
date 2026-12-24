import { type Job, Queue, UnrecoverableError, Worker } from 'bullmq';
import { Redis } from 'ioredis';
import pg from 'pg';
import { config } from './config.ts';
import { type Actor, withTenant, type Tx } from './db.ts';
import { logger } from './logger.ts';
import type { OutboxEvents, OutboxType } from './outbox.ts';

const QUEUE = 'outbox';
const MAX_ATTEMPTS = 8;
const BATCH = 100;
/** An event still unfinished after this long is queued again, in case Redis lost it. */
const REQUEUE_AFTER = '1 hour';

export type Handlers = {
  [K in OutboxType]: (
    tx: Tx,
    tenantId: string,
    payload: OutboxEvents[K],
    actor: Actor,
  ) => Promise<void>;
};
const JOB_TIMEOUT_MS = 5 * 60_000;
/** Jobs whose many queries must all describe the same moment. */
const ONE_MOMENT: ReadonlySet<string> = new Set<OutboxType>(['export.requested']);
interface JobData {
  tenantId: string;
  eventId: string;
}

/**
 * Moves committed outbox rows into the queue. Connects as erp_dispatcher, which can see
 * ids in the outbox table and nothing else, not even the payloads.
 */
export class Dispatcher {
  private readonly pool = new pg.Pool({ connectionString: config.DISPATCHER_DATABASE_URL, max: 2 });
  private readonly connection = new Redis(config.REDIS_URL, { maxRetriesPerRequest: null });
  private readonly queue: Queue<JobData>;
  private timer: NodeJS.Timeout | undefined;
  private stopped = false;

  constructor(prefix = 'erp') {
    this.queue = new Queue(QUEUE, { connection: this.connection, prefix });
    this.pool.on('error', (error) => logger.error({ err: error }, 'Dispatcher database error'));
  }

  async dispatchOnce(): Promise<number> {
    const db = await this.pool.connect();
    try {
      await db.query('BEGIN');
      const { rows } = await db.query<{ id: string; tenant_id: string }>(
        `SELECT id, tenant_id FROM outbox_event
         WHERE completed_at IS NULL AND failed_at IS NULL
           AND (published_at IS NULL OR published_at < now() - interval '${REQUEUE_AFTER}')
         ORDER BY created_at LIMIT ${BATCH} FOR UPDATE SKIP LOCKED`,
      );
      if (rows.length > 0) {
        await this.queue.addBulk(
          rows.map((row) => ({
            name: 'event',
            data: { tenantId: row.tenant_id, eventId: row.id },
            opts: {
              // Same id, so queueing an event again while it is still there does nothing.
              jobId: row.id,
              attempts: MAX_ATTEMPTS,
              backoff: { type: 'exponential', delay: 2000 },
              removeOnComplete: true,
              removeOnFail: true,
            },
          })),
        );
        await db.query('UPDATE outbox_event SET published_at = now() WHERE id = ANY($1::uuid[])', [
          rows.map((row) => row.id),
        ]);
      }
      await db.query('COMMIT');
      return rows.length;
    } catch (error) {
      await db.query('ROLLBACK');
      throw error;
    } finally {
      db.release();
    }
  }

  start(everyMs = 1000): void {
    const tick = async () => {
      let count = 0;
      try {
        count = await this.dispatchOnce();
      } catch (error) {
        logger.error({ err: error }, 'Outbox dispatch failed');
      }
      if (!this.stopped) this.timer = setTimeout(() => void tick(), count === BATCH ? 0 : everyMs);
    };
    void tick();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    clearTimeout(this.timer);
    await this.queue.close();
    await this.connection.quit();
    await this.pool.end();
  }
}

/** Runs one event inside its own company, exactly as a request would. */
export async function processEvent(
  handlers: Handlers,
  { tenantId, eventId }: Pick<JobData, 'tenantId' | 'eventId'>,
): Promise<'done' | 'skipped'> {
  // The event says who caused it. Reading it needs only the company.
  const found = await withTenant(tenantId, { userId: '' }, async (tx) => {
    const event = await tx.outboxEvent.findFirst({ where: { id: eventId, completedAt: null } });
    return event;
  });
  if (!found) return 'skipped';
  const actor = { userId: found.actorId, requestId: `job:${eventId}` };
  return withTenant(tenantId, actor, async (tx) => {
    // Waits for the lock and does not skip: the dispatcher may still hold the row for a moment after
    // queueing it. A second worker with the same event waits too, then finds it completed.
    const locked = await tx.$queryRaw<{ type: OutboxType; payload: unknown }[]>`
      SELECT type, payload FROM outbox_event
      WHERE id = ${eventId}::uuid AND completed_at IS NULL FOR UPDATE`;
    const event = locked[0];
    if (!event) return 'skipped';
    const handler = handlers[event.type] as
      | ((tx: Tx, tenantId: string, payload: unknown, actor: Actor) => Promise<void>)
      | undefined;
    if (!handler) throw new UnrecoverableError(`No handler for ${event.type}`);
    await handler(tx, tenantId, event.payload, actor);
    await tx.outboxEvent.updateMany({
      where: { id: eventId },
      data: { completedAt: new Date(), lastError: null },
    });
    return 'done';
  }, { timeout: JOB_TIMEOUT_MS, ...(ONE_MOMENT.has(found.type) ? { isolationLevel: 'RepeatableRead' } : {}) });
}

export function startWorker(handlers: Handlers, prefix = 'erp'): Worker<JobData> {
  const connection = new Redis(config.REDIS_URL, { maxRetriesPerRequest: null });
  const worker = new Worker<JobData>(QUEUE, (job) => processEvent(handlers, job.data), {
    connection,
    prefix,
    concurrency: 5,
  });
  worker.on('completed', (job) => logger.info({ ...job.data }, 'job done'));
  worker.on('failed', (job, error) => void recordFailure(job, error));
  worker.on('error', (error) => logger.error({ err: error }, 'Worker error'));
  worker.on('closed', () => void connection.quit());
  return worker;
}

async function recordFailure(job: Job<JobData> | undefined, error: Error): Promise<void> {
  if (!job) return;
  const final =
    error instanceof UnrecoverableError || job.attemptsMade >= (job.opts.attempts ?? 1);
  logger.error({ err: error, ...job.data, attempt: job.attemptsMade, final }, 'job failed');
  try {
    await withTenant(job.data.tenantId, { userId: '' }, (tx) =>
      tx.outboxEvent.updateMany({
        where: { id: job.data.eventId },
        data: { lastError: error.message.slice(0, 1000), ...(final ? { failedAt: new Date() } : {}) },
      }),
    );
  } catch (cause) {
    logger.error({ err: cause }, 'Could not record the job failure');
  }
}
