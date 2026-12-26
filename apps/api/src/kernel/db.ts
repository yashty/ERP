import { PrismaPg } from '@prisma/adapter-pg';
import { Prisma, PrismaClient } from '../generated/prisma/client.ts';
import { config } from './config.ts';

/** Types only: modules reach the database through withTenant(). */
export type { ImportJob as ImportJobRow } from '../generated/prisma/client.ts';
export { Prisma };

/**
 * The client stays private to this file. All access goes through the functions below, so
 * every query runs in a transaction that states who is asking.
 */
const client = new PrismaClient({
  adapter: new PrismaPg({ connectionString: config.DATABASE_URL, max: 20 }),
  transactionOptions: { timeout: 15_000, maxWait: 10_000 },
});

export type Tx = Omit<Prisma.TransactionClient, '$transaction'>;

export interface Actor {
  userId: string;
  requestId?: string | undefined;
}

interface TxOptions {
  timeout: number;
  /** Every query sees the data as it was at the start. */
  isolationLevel?: 'RepeatableRead';
}

async function run<T>(
  settings: Record<string, string>,
  work: (tx: Tx) => Promise<T>,
  options?: TxOptions,
): Promise<T> {
  return client.$transaction(async (tx) => {
    // `true` limits each setting to this transaction, so a pooled connection cannot
    // carry it to the next request.
    const calls = Object.entries(settings).map(
      ([name, value]) => Prisma.sql`set_config(${name}, ${value}, true)`,
    );
    await tx.$executeRaw`SELECT ${Prisma.join(calls)}`;
    return work(tx);
  }, options);
}

/** Work inside one company. Rows of any other company are invisible. */
export function withTenant<T>(
  tenantId: string,
  actor: Actor,
  work: (tx: Tx) => Promise<T>,
  /** Jobs may need longer than the 15 seconds a request gets. */
  options?: TxOptions,
): Promise<T> {
  return run(
    {
      'app.tenant_id': tenantId,
      'app.user_id': actor.userId,
      'app.request_id': actor.requestId ?? '',
    },
    work,
    options,
  );
}

/** Work outside any company: the person's own profile and company list. */
export function withUser<T>(actor: Actor, work: (tx: Tx) => Promise<T>): Promise<T> {
  return run({ 'app.user_id': actor.userId, 'app.request_id': actor.requestId ?? '' }, work);
}

/** Sign-in only: reach the account that has this email address, before we know its id. */
export function withLoginEmail<T>(email: string, work: (tx: Tx) => Promise<T>): Promise<T> {
  return run({ 'app.login_email': email }, work);
}

export async function pingDatabase(): Promise<void> {
  await client.$queryRaw`SELECT 1`;
}

export async function disconnectDatabase(): Promise<void> {
  await client.$disconnect();
}

export function isUniqueViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
}

/** The code of a rule that a database trigger enforces, such as `period_closed`. */
export function brokenRule(error: unknown): string | undefined {
  return error instanceof Error ? /RULE:(\w+)/.exec(error.message)?.[1] : undefined;
}

/** A foreign key points at nothing, or at another company's row, which is the same to us. */
export function isBrokenReference(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2003';
}
