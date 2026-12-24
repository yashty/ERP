import { randomBytes } from 'node:crypto';
import type { Express, Request, Response } from 'express';
import * as oidc from 'openid-client';
import { z } from 'zod';
import { config } from '../../kernel/config.ts';
import { withLoginSubject } from '../../kernel/db.ts';
import { requireSession } from '../../kernel/http.ts';
import { logger } from '../../kernel/logger.ts';
import { limitRate } from '../../kernel/rate-limit.ts';
import { redis } from '../../kernel/redis.ts';
import {
  clearCookie,
  createSession,
  destroySession,
  LOGIN_COOKIE,
  readCookie,
  SESSION_COOKIE,
  setCookie,
  setSessionCookie,
} from '../../kernel/session.ts';

const LOGIN_SECONDS = 15 * 60;
const CALLBACK = new URL('/api/auth/callback', config.WEB_ORIGIN).href;

let provider: Promise<oidc.Configuration> | undefined;
function getProvider(): Promise<oidc.Configuration> {
  const insecure = config.OIDC_ISSUER.startsWith('http://');
  provider ??= oidc
    .discovery(
      new URL(config.OIDC_ISSUER),
      config.OIDC_CLIENT_ID,
      config.OIDC_CLIENT_SECRET,
      undefined,
      // Plain http is for local use only; loadConfig refuses it in production.
      insecure ? { execute: [oidc.allowInsecureRequests] } : {},
    )
    .catch((error: unknown) => {
      provider = undefined; // Try again on the next sign-in.
      throw error;
    });
  return provider;
}

const loginSchema = z.object({
  verifier: z.string(),
  state: z.string(),
  nonce: z.string(),
  returnTo: z.string(),
});

/** Only paths on our own site, so a sign-in link cannot send people elsewhere. */
export function safeReturnPath(value: unknown): string {
  if (typeof value !== 'string' || !value.startsWith('/')) return '/companies';
  try {
    const url = new URL(value, config.WEB_ORIGIN);
    if (url.origin === new URL(config.WEB_ORIGIN).origin) return url.pathname + url.search;
  } catch {
    // Not a URL: fall through.
  }
  return '/companies';
}

const claimsSchema = z.object({
  sub: z.string().min(1),
  email: z.email().toLowerCase(),
  email_verified: z.boolean().default(false),
  name: z.string().optional(),
});

async function login(req: Request, res: Response): Promise<void> {
  await limitRate(`login:${req.ip}`, 60, 60);
  const server = await getProvider();
  const data = {
    verifier: oidc.randomPKCECodeVerifier(),
    state: oidc.randomState(),
    nonce: oidc.randomNonce(),
    returnTo: safeReturnPath(req.query.returnTo),
  };
  const id = randomBytes(32).toString('base64url');
  await redis.set(`login:${id}`, JSON.stringify(data), 'EX', LOGIN_SECONDS);
  setCookie(res, LOGIN_COOKIE, id, LOGIN_SECONDS);
  const url = oidc.buildAuthorizationUrl(server, {
    redirect_uri: CALLBACK,
    scope: 'openid email profile',
    code_challenge: await oidc.calculatePKCECodeChallenge(data.verifier),
    code_challenge_method: 'S256',
    state: data.state,
    nonce: data.nonce,
    ...(req.query.signUp === '1' ? { prompt: 'create' } : {}),
    ...(req.query.locale === 'hi' ? { ui_locales: 'hi' } : {}),
  });
  res.redirect(url.href);
}

async function callback(req: Request, res: Response): Promise<void> {
  await limitRate(`login:${req.ip}`, 60, 60);
  const loginId = readCookie(req, LOGIN_COOKIE);
  clearCookie(res, LOGIN_COOKIE);
  try {
    // GETDEL: a sign-in attempt can be completed once.
    const raw = loginId ? await redis.getdel(`login:${loginId}`) : null;
    if (!raw) throw new Error('No sign-in in progress');
    const data = loginSchema.parse(JSON.parse(raw));
    const tokens = await oidc.authorizationCodeGrant(
      await getProvider(),
      new URL(req.originalUrl, config.WEB_ORIGIN),
      {
        pkceCodeVerifier: data.verifier,
        expectedState: data.state,
        expectedNonce: data.nonce,
        idTokenExpected: true,
      },
    );
    const userId = await signIn(claimsSchema.parse(tokens.claims()));
    const previous = readCookie(req, SESSION_COOKIE);
    if (previous) await destroySession(previous);
    setSessionCookie(res, await createSession(userId, tokens.id_token));
    res.redirect(data.returnTo);
  } catch (error) {
    logger.warn({ err: error }, 'Sign-in failed');
    res.redirect('/?error=sign_in_failed');
  }
}

export async function signIn(claims: z.output<typeof claimsSchema>): Promise<string> {
  const profile = {
    email: claims.email,
    emailVerified: claims.email_verified,
    name: claims.name?.trim() || claims.email,
  };
  const user = await withLoginSubject(claims.sub, (tx) =>
    tx.appUser.upsert({
      where: { keycloakSubject: claims.sub },
      create: { keycloakSubject: claims.sub, ...profile },
      update: profile,
    }),
  );
  return user.id;
}

async function logout(req: Request, res: Response): Promise<void> {
  const session = await requireSession(req);
  const id = readCookie(req, SESSION_COOKIE);
  if (id) await destroySession(id);
  clearCookie(res, SESSION_COOKIE);
  let redirectTo = '/';
  if (session.idToken) {
    try {
      redirectTo = oidc.buildEndSessionUrl(await getProvider(), {
        id_token_hint: session.idToken,
        post_logout_redirect_uri: new URL('/', config.WEB_ORIGIN).href,
      }).href;
    } catch (error) {
      logger.warn({ err: error }, 'Keycloak was not reachable at sign-out');
    }
  }
  res.json({ redirectTo });
}

export function mountAuth(app: Express): void {
  app.get('/api/auth/login', login);
  app.get('/api/auth/callback', callback);
  app.post('/api/auth/logout', logout);
}
