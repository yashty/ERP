import { createHash, randomBytes } from 'node:crypto';
import type { Request, Response } from 'express';
import { config } from './config.ts';
import { redis } from './redis.ts';

/**
 * Sessions live in Redis. The browser holds only a random id; Redis stores its hash, so
 * a copy of Redis cannot be used to sign in.
 */
const IDLE_SECONDS = 2 * 60 * 60;
const ABSOLUTE_SECONDS = 12 * 60 * 60;

const secure = config.WEB_ORIGIN.startsWith('https://');
// The __Host- prefix makes browsers insist on Secure, path=/ and no other domain.
export const SESSION_COOKIE = secure ? '__Host-erp_session' : 'erp_session';

export interface SessionData {
  userId: string;
  csrfToken: string;
  startedAt: number;
  /** A support employee who may look at one company, as long as its owner allows. */
  support?: { tenantId: string; accessId: string; staffName: string };
}

const revokedKey = (userId: string) => `sessions-revoked:${userId}`;
const keyOf = (id: string) => `session:${createHash('sha256').update(id).digest('hex')}`;

export async function createSession(userId: string, support?: SessionData['support']): Promise<string> {
  const id = randomBytes(32).toString('base64url');
  const data: SessionData = {
    userId,
    csrfToken: randomBytes(32).toString('base64url'),
    startedAt: Date.now(),
    ...(support ? { support } : {}),
  };
  await redis.set(keyOf(id), JSON.stringify(data), 'EX', IDLE_SECONDS);
  return id;
}

export async function readSession(id: string): Promise<SessionData | null> {
  const key = keyOf(id);
  const raw = await redis.get(key);
  if (!raw) return null;
  const data = JSON.parse(raw) as SessionData;
  const left = ABSOLUTE_SECONDS - Math.floor((Date.now() - data.startedAt) / 1000);
  const revokedAt = Number((await redis.get(revokedKey(data.userId))) ?? 0);
  if (left <= 0 || data.startedAt < revokedAt) {
    await redis.del(key);
    return null;
  }
  await redis.expire(key, Math.min(IDLE_SECONDS, left));
  return data;
}

export async function destroySession(id: string): Promise<void> {
  await redis.del(keyOf(id));
}

/** Signs a person out everywhere, for example after a password change. */
export async function revokeSessions(userId: string): Promise<void> {
  await redis.set(revokedKey(userId), Date.now(), 'EX', ABSOLUTE_SECONDS);
}

export function readCookie(req: Request, name: string): string | undefined {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const at = part.indexOf('=');
    if (at > 0 && part.slice(0, at).trim() === name) return part.slice(at + 1).trim();
  }
  return undefined;
}

const cookieOptions = { httpOnly: true, secure, sameSite: 'lax', path: '/' } as const;

export function setSessionCookie(res: Response, id: string): void {
  res.cookie(SESSION_COOKIE, id, { ...cookieOptions, maxAge: ABSOLUTE_SECONDS * 1000 });
}

export function clearSessionCookie(res: Response): void {
  res.clearCookie(SESSION_COOKIE, cookieOptions);
}
