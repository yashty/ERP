import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { config } from './config.ts';
import { AppError } from './errors.ts';
import { logger } from './logger.ts';

/**
 * scrypt at an OWASP-recommended setting (N=2^15, r=8, p=3), about 32 MB for each check. The
 * settings are stored with each hash, so they can be raised later.
 */
const SETTINGS = { logN: 15, r: 8, p: 3 };
const HASH_BYTES = 32;

function derive(password: string, salt: Buffer, s: typeof SETTINGS): Promise<Buffer> {
  const options = { N: 2 ** s.logN, r: s.r, p: s.p, maxmem: 64 * 1024 * 1024 };
  return new Promise((resolve, reject) => {
    // NFKC: the same password typed on different keyboards gives the same text.
    scrypt(password.normalize('NFKC'), salt, HASH_BYTES, options, (error, key) =>
      error ? reject(error) : resolve(key),
    );
  });
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const hash = await derive(password, salt, SETTINGS);
  const { logN, r, p } = SETTINGS;
  return ['scrypt', logN, r, p, salt.toString('base64url'), hash.toString('base64url')].join('$');
}

// Checked when there is no such account, so both answers take the same time.
const NOBODY = hashPassword(randomBytes(32).toString('hex'));

export async function checkPassword(password: string, stored: string | undefined): Promise<boolean> {
  const [, logN, r, p, salt = '', hash = ''] = (stored ?? (await NOBODY)).split('$');
  const settings = { logN: Number(logN), r: Number(r), p: Number(p) };
  const actual = await derive(password, Buffer.from(salt, 'base64url'), settings);
  return timingSafeEqual(actual, Buffer.from(hash, 'base64url')) && stored !== undefined;
}

/**
 * Asks Have I Been Pwned whether a password is on a list of leaked ones. Only the first 5 characters of
 * its SHA-1 hash leave us, which hundreds of other passwords share. If the service does not answer, the
 * password is accepted: a problem there must not stop people from signing up.
 */
export async function assertNotLeaked(password: string): Promise<void> {
  if (config.LEAKED_PASSWORD_CHECK === 'off') return;
  const hash = createHash('sha1').update(password).digest('hex').toUpperCase();
  let list: string;
  try {
    const res = await fetch(`https://api.pwnedpasswords.com/range/${hash.slice(0, 5)}`, {
      // Padding hides from an onlooker how long the list is. Padded lines have the count 0.
      headers: { 'Add-Padding': 'true', 'User-Agent': 'erp' },
      signal: AbortSignal.timeout(2000),
    });
    if (!res.ok) throw new Error(`Status ${res.status}`);
    list = await res.text();
  } catch (error) {
    logger.warn({ err: error }, 'The list of leaked passwords does not answer');
    return;
  }
  if (isListed(hash.slice(5), list)) throw new AppError('password_leaked', 'This password was leaked somewhere');
}
export const isListed = (rest: string, list: string) =>
  list.split('\n').some((line) => {
    const [suffix, count] = line.trim().split(':');
    return suffix === rest && Number(count) > 0;
  });

const OBVIOUS = ['password', 'qwertyuiop', '1234567890', 'iloveyou', 'letmein', 'welcome', 'admin'];

/** Length is checked by the schema. This refuses long passwords that are still easy to guess. */
export function assertStrong(password: string, person: { email: string; name: string }): void {
  const text = password.normalize('NFKC').toLowerCase();
  const own = [person.email.split('@')[0] ?? '', ...person.name.toLowerCase().split(/\s+/)];
  // What is left once the guessable parts are removed must still be worth something.
  const rest = [...OBVIOUS, ...own.filter((word) => word.length >= 4)].reduce(
    (left, word) => left.replaceAll(word, ''),
    text,
  );
  if (rest.length < 8 || new Set(text).size < 5) {
    throw new AppError('password_weak', 'This password is easy to guess');
  }
}
