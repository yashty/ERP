import { createHash } from 'node:crypto';
import { Prisma } from '../generated/prisma/client.ts';
import type { Tx } from './db.ts';
import { AppError } from './errors.ts';

/** Same content always gives the same text, whatever order the keys arrive in. */
function stable(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) =>
    v !== null && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1)))
      : v,
  );
}

export function hashRequest(parts: unknown): string {
  return createHash('sha256').update(stable(parts)).digest('hex');
}

/**
 * Runs `work` once per key. The key is claimed in the caller's transaction: a simultaneous
 * repeat waits on the insert, then replays the stored answer. If the first attempt fails,
 * its claim rolls back and the repeat runs normally.
 */
export async function once<T>(
  tx: Tx,
  request: { tenantId: string; key: string; hash: string },
  work: () => Promise<{ status: number; body: T }>,
): Promise<{ status: number; body: T; replayed: boolean }> {
  const { tenantId, key, hash } = request;
  const claimed = await tx.$executeRaw`
    INSERT INTO idempotency_key (tenant_id, key, request_hash)
    VALUES (${tenantId}::uuid, ${key}, ${hash}) ON CONFLICT DO NOTHING`;
  if (claimed === 0) {
    const row = await tx.idempotencyKey.findUniqueOrThrow({
      where: { tenantId_key: { tenantId, key } },
    });
    if (row.requestHash !== hash) {
      throw new AppError('idempotency_key_reused', 'This key was used for a different request');
    }
    return { status: row.statusCode ?? 200, body: row.response as T, replayed: true };
  }
  const result = await work();
  await tx.idempotencyKey.update({
    where: { tenantId_key: { tenantId, key } },
    data: {
      statusCode: result.status,
      response: result.body === null ? Prisma.JsonNull : (result.body as Prisma.InputJsonValue),
    },
  });
  return { ...result, replayed: false };
}
