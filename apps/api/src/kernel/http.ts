import { randomUUID } from 'node:crypto';
import { ERROR_CODES, type Permission } from '@erp/shared';
import type { Express, NextFunction, Request, Response } from 'express';
import { z } from 'zod';
import { config } from './config.ts';
import { type Actor, isUniqueViolation, type Tx, withTenant } from './db.ts';
import { AppError, notFound } from './errors.ts';
import { hashRequest, once } from './idempotency.ts';
import { logger } from './logger.ts';
import { limitRate } from './rate-limit.ts';
import { readCookie, readSession, SESSION_COOKIE, type SessionData } from './session.ts';

/**
 * Every endpoint is declared with `publicRoute`, `userRoute` or `companyRoute`. The declaration drives the
 * checks, the OpenAPI file and the generated tenant-isolation tests, so an endpoint cannot
 * exist without them.
 */
type Method = 'get' | 'post' | 'put' | 'delete';
type Shape = z.ZodType;

interface Common<P extends Shape, Q extends Shape, B extends Shape, R extends Shape> {
  method: Method;
  /** OpenAPI style, for example `/companies/{companyId}/members/{memberId}`. */
  path: string;
  summary: string;
  params?: P;
  query?: Q;
  body?: B;
  response: R;
  status?: 200 | 201;
}

interface Input<P extends Shape, Q extends Shape, B extends Shape> {
  params: z.output<P>;
  query: z.output<Q>;
  body: z.output<B>;
  actor: Actor;
}

export interface UserContext<P extends Shape, Q extends Shape, B extends Shape>
  extends Input<P, Q, B> {
  session: SessionData;
  idempotencyKey: string;
  req: Request;
  res: Response;
}

export interface CompanyContext<P extends Shape, Q extends Shape, B extends Shape>
  extends Input<P, Q, B> {
  tx: Tx;
  tenantId: string;
  permissions: ReadonlySet<Permission>;
}

export interface RouteInfo {
  scope: 'public' | 'user' | 'company';
  method: Method;
  path: string;
  summary: string;
  permission?: Permission | null;
  params?: Shape | undefined;
  query?: Shape | undefined;
  body?: Shape | undefined;
  response: Shape;
  status: number;
  handle: (req: Request, res: Response) => Promise<void>;
}

/** Supplied by the identity module, which owns memberships. */
export type LoadPermissions = (tx: Tx, userId: string) => Promise<ReadonlySet<Permission> | null>;

const isWrite = (method: Method) => method !== 'get';
const idempotencyKeySchema = z.string().regex(/^[\w-]{8,100}$/);

function parse<S extends Shape>(schema: S | undefined, value: unknown, where: string): z.output<S> {
  if (!schema) return undefined as z.output<S>;
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  throw new AppError(
    'validation_failed',
    'Some values are not valid',
    result.error.issues.map((issue) => ({
      path: [where === 'body' ? '' : where, ...issue.path.map(String)].filter(Boolean).join('.'),
      message: issue.message,
    })),
  );
}

export function requestIdOf(res: Response): string {
  return res.locals.requestId as string;
}

const fromOurOrigin = (req: Request) => req.headers.origin === new URL(config.WEB_ORIGIN).origin;

export async function requireSession(req: Request): Promise<SessionData> {
  const id = readCookie(req, SESSION_COOKIE);
  const session = id ? await readSession(id) : null;
  if (!session) throw new AppError('not_signed_in', 'Please sign in');
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    if ((req.headers.origin && !fromOurOrigin(req)) || req.headers['x-csrf-token'] !== session.csrfToken) {
      throw new AppError('csrf_failed', 'Reload the page and try again');
    }
  }
  await limitRate(`user:${session.userId}`, 600, 60);
  return session;
}

function readIdempotencyKey(req: Request, method: Method): string {
  if (!isWrite(method)) return '';
  const result = idempotencyKeySchema.safeParse(req.headers['idempotency-key']);
  if (!result.success) {
    throw new AppError('idempotency_key_required', 'Send an Idempotency-Key header with each change');
  }
  return result.data;
}

/** An endpoint that works before sign-in. Browsers must call it from our own pages. */
export function publicRoute<B extends Shape, R extends Shape>(spec: {
  method: 'post';
  path: string;
  summary: string;
  body: B;
  response: R;
  handler: (ctx: { body: z.output<B>; req: Request; res: Response }) => Promise<z.input<R>>;
}): RouteInfo {
  return {
    ...spec,
    scope: 'public',
    status: 200,
    handle: async (req, res) => {
      // There is no session yet to hold a CSRF token, so the Origin header is required.
      if (!fromOurOrigin(req)) throw new AppError('csrf_failed', 'Reload the page and try again');
      await limitRate(`public:${req.ip}`, 60, 60);
      const body = parse(spec.body, req.body, 'body');
      res.json(spec.response.parse(await spec.handler({ body, req, res })));
    },
  };
}

export function userRoute<
  P extends Shape = z.ZodUndefined,
  Q extends Shape = z.ZodUndefined,
  B extends Shape = z.ZodUndefined,
  R extends Shape = Shape,
>(
  spec: Common<P, Q, B, R> & { handler: (ctx: UserContext<P, Q, B>) => Promise<z.input<R>> },
): RouteInfo {
  const status = spec.status ?? 200;
  return {
    ...spec,
    scope: 'user',
    status,
    handle: async (req, res) => {
      const session = await requireSession(req);
      res.locals.userId = session.userId;
      const result = await spec.handler({
        req,
        res,
        session,
        actor: { userId: session.userId, requestId: requestIdOf(res) },
        params: parse(spec.params, req.params, 'params'),
        query: parse(spec.query, req.query, 'query'),
        body: parse(spec.body, req.body, 'body'),
        idempotencyKey: readIdempotencyKey(req, spec.method),
      });
      res.status(status).json(spec.response.parse(result));
    },
  };
}

/**
 * An endpoint inside one company. The handler runs in a single transaction that is limited
 * to that company; membership and permission are already checked, and repeats of a write are
 * already handled.
 */
export function companyRoute<
  P extends Shape = z.ZodUndefined,
  Q extends Shape = z.ZodUndefined,
  B extends Shape = z.ZodUndefined,
  R extends Shape = Shape,
>(
  loadPermissions: LoadPermissions,
  spec: Common<P, Q, B, R> & {
    /** `null` means any member of the company. */
    permission: Permission | null;
    handler: (ctx: CompanyContext<P, Q, B>) => Promise<z.input<R>>;
  },
): RouteInfo {
  const status = spec.status ?? 200;
  return {
    ...spec,
    scope: 'company',
    status,
    handle: async (req, res) => {
      const session = await requireSession(req);
      const { companyId: tenantId } = parse(
        z.object({ companyId: z.uuid() }),
        { companyId: req.params.companyId },
        'params',
      );
      res.locals.userId = session.userId;
      res.locals.tenantId = tenantId;
      const input = {
        params: parse(spec.params, req.params, 'params'),
        query: parse(spec.query, req.query, 'query'),
        body: parse(spec.body, req.body, 'body'),
      };
      const key = readIdempotencyKey(req, spec.method);
      const actor = { userId: session.userId, requestId: requestIdOf(res) };

      const result = await withTenant(tenantId, actor, async (tx) => {
        const permissions = await loadPermissions(tx, session.userId);
        // Same answer whether the company does not exist or is someone else's.
        if (!permissions) throw notFound();
        if (spec.permission && !permissions.has(spec.permission)) {
          throw new AppError('forbidden', 'Your role does not allow this');
        }
        const work = async () => ({
          status,
          body: spec.response.parse(
            await spec.handler({ ...input, actor, tx, tenantId, permissions }),
          ),
        });
        if (!isWrite(spec.method)) return { ...(await work()), replayed: false };
        const hash = hashRequest([session.userId, spec.method, req.path, input.body ?? null]);
        return once(tx, { tenantId, key, hash }, work);
      });
      if (result.replayed) res.setHeader('Idempotency-Replayed', 'true');
      res.status(result.status).json(result.body);
    },
  };
}

export function mountRoutes(app: Express, routes: readonly RouteInfo[]): void {
  for (const route of routes) {
    const path = `/api/v1${route.path.replaceAll(/\{(\w+)\}/g, ':$1')}`;
    app[route.method](path, (req, res) => route.handle(req, res));
  }
}

export function requestContext(req: Request, res: Response, next: NextFunction): void {
  const started = performance.now();
  // Always our own id: a caller's value could be used to confuse the audit log.
  const requestId = randomUUID();
  res.locals.requestId = requestId;
  res.setHeader('X-Request-Id', requestId);
  res.setHeader('Cache-Control', 'no-store');
  res.on('finish', () => {
    logger.info(
      {
        requestId,
        tenantId: res.locals.tenantId as string | undefined,
        userId: res.locals.userId as string | undefined,
        method: req.method,
        // Path only: query strings can hold login codes.
        path: req.originalUrl.split('?')[0],
        status: res.statusCode,
        ms: Math.round(performance.now() - started),
      },
      'request',
    );
  });
  next();
}

export function handleError(
  error: unknown,
  _req: Request,
  res: Response,
  next: NextFunction,
): void {
  if (res.headersSent) {
    next(error);
    return;
  }
  const requestId = requestIdOf(res);
  let known: AppError;
  if (error instanceof AppError) known = error;
  else if (isUniqueViolation(error)) known = new AppError('conflict', 'Someone changed this first');
  else if (isBadRequest(error)) known = new AppError('validation_failed', 'Not a valid request');
  else {
    logger.error({ err: error, requestId, tenantId: res.locals.tenantId as string }, 'unhandled');
    known = new AppError('internal_error', 'Something went wrong on our side');
  }
  res.status(known.status).json({
    error: {
      code: known.code satisfies (typeof ERROR_CODES)[number],
      message: known.message,
      requestId,
      ...(known.fields ? { fields: known.fields } : {}),
    },
  });
}

/** Malformed JSON or an oversized body, as raised by Express itself. */
function isBadRequest(error: unknown): boolean {
  if (!(error instanceof Error) || !('status' in error)) return false;
  const status = error.status;
  return typeof status === 'number' && status >= 400 && status < 500;
}
