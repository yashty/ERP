import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

/** Six-digit codes from an authenticator app: RFC 6238 with SHA-1 and 30 seconds, which every app supports. */
const STEP_SECONDS = 30;
const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function toBase32(data: Buffer): string {
  let bits = '';
  for (const byte of data) bits += byte.toString(2).padStart(8, '0');
  return (bits.match(/.{1,5}/g) ?? []).map((five) => LETTERS[parseInt(five.padEnd(5, '0'), 2)]).join('');
}
export function fromBase32(text: string): Buffer {
  const bits = [...text].map((letter) => LETTERS.indexOf(letter).toString(2).padStart(5, '0')).join('');
  return Buffer.from((bits.match(/.{8}/g) ?? []).map((byte) => parseInt(byte, 2)));
}

export const newSecret = () => toBase32(randomBytes(20));

export function codeAt(secret: string, step: number, digits = 6): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const mac = createHmac('sha1', fromBase32(secret)).update(counter).digest();
  const at = (mac.at(-1) ?? 0) & 15;
  return String((mac.readUInt32BE(at) & 0x7fffffff) % 10 ** digits).padStart(digits, '0');
}
export const stepAt = (date: Date) => Math.floor(date.getTime() / 1000 / STEP_SECONDS);

/**
 * The step the code belongs to, or null. One step early or late is accepted, for clocks that differ.
 * Save the step and pass it next time: a code works only once, also for someone who saw it typed.
 */
export function checkCode(secret: string, code: string, lastStep: number, now = new Date()): number | null {
  const current = stepAt(now);
  let found: number | null = null;
  for (const step of [current - 1, current, current + 1]) {
    const expected = Buffer.from(codeAt(secret, step));
    const given = Buffer.from(code);
    if (step > lastStep && expected.length === given.length && timingSafeEqual(expected, given)) found = step;
  }
  return found;
}

export const setupLink = (secret: string, account: string, issuer: string) =>
  `otpauth://totp/${encodeURIComponent(`${issuer}:${account}`)}?${new URLSearchParams({ secret, issuer }).toString()}`;

/** For a lost phone. Random enough (50 bits) that a plain hash is safe. */
export const newRecoveryCodes = () => Array.from({ length: 8 }, () => toBase32(randomBytes(7)).slice(0, 10).toLowerCase());
export const hashRecoveryCode = (code: string) =>
  createHash('sha256').update(code.toLowerCase().replaceAll(/[^a-z2-7]/g, '')).digest('hex');
