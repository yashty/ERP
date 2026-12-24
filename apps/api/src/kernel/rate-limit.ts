import { AppError } from './errors.ts';
import { redis } from './redis.ts';

const COUNT = `
local n = redis.call('INCR', KEYS[1])
if n == 1 then redis.call('PEXPIRE', KEYS[1], ARGV[1]) end
return n`;

/** Fixed window, shared by all API processes. */
export async function limitRate(bucket: string, max: number, windowSeconds: number): Promise<void> {
  const count = (await redis.eval(COUNT, 1, `rate:${bucket}`, windowSeconds * 1000)) as number;
  if (count > max) throw new AppError('rate_limited', 'Too many requests. Wait a minute and try again.');
}
