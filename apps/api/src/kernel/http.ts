import { createHash, randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { ERROR_CODES, type ErrorCode, type Feature, type Permission } from '@erp/shared';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { config } from './config.ts';
import { type Actor, brokenRule, isBrokenReference, isUniqueViolation, type Tx, withTenant } from './db.ts';
import { assertPaid } from './entitlements.ts';
import { AppError, notFound } from './errors.ts';
import { hashRequest, once } from './idempotency.ts';
import { logger } from './logger.ts';
import { countRequest } from './metrics.ts';
import { limitRate } from './rate-limit.ts';
import { reportError } from './report-error.ts';
import { supportPermissions } from './support.ts';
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
  /** The uploaded file. Empty unless the route sets `upload`. */
  file: Buffer;
}

export interface FileType {
  /** `image/*` works too. */
  contentType: string;
  maxBytes: number;
  /** What to say when something else comes. Excel is the usual kind. */
  wrongType?: ErrorCode;
}

/**
 * Handlers of a route with `download` return this instead of JSON. Slow files are given as a
 * function, which runs after the database transaction is over.
 */
export const downloadSchema = z.object({
  fileName: z.string(),
  data: z.union([z.instanceof(Buffer), z.custom<() => Promise<Buffer>>((value) => typeof value === 'function')]),
});
type Download = z.infer<typeof downloadSchema>;
const contentOf = ({ data }: Download) => (typeof data === 'function' ? data() : Promise.resolve(data));

export interface RouteInfo {
  scope: 'public' | 'user' | 'company';
  method: Method;
  path: string;
  summary: string;
  /** Any one of these is enough. `null` means any member of the company. */
  permission?: Permission | readonly Permission[] | null;
  upload?: FileType;
  download?: { contentType: string };
  /** A change that also works when the company has not paid. */
  whenUnpaid?: boolean;
  calculates?: boolean;
  feature?: Feature;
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
  if (req.res) req.res.locals.support = session.support !== undefined;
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

/** A file for anyone who holds the link. The link itself is the secret. */
export function linkRoute(spec: {
  path: string;
  summary: string;
  contentType: string;
  handler: (token: string) => Promise<Download>;
}): RouteInfo {
  return {
    ...spec,
    method: 'get',
    scope: 'public',
    params: z.object({ token: z.string().max(300) }),
    response: downloadSchema,
    download: { contentType: spec.contentType },
    status: 200,
    handle: async (req, res) => {
      await limitRate(`link:${req.ip}`, 30, 60);
      const file = await spec.handler(String(req.params.token));
      const data = await contentOf(file);
      res.setHeader('X-Robots-Tag', 'noindex');
      res.setHeader('Content-Disposition', `inline; filename="${file.fileName}"`);
      res.type(spec.contentType).send(data);
    },
  };
}

/** A message from another service. It must prove itself with a signature over the exact bytes it sent. */
export function webhookRoute(spec: {
  path: `/webhooks/${string}`;
  summary: string;
  handler: (body: Buffer, req: Request) => Promise<void>;
}): RouteInfo {
  return {
    ...spec,
    method: 'post',
    scope: 'public',
    response: z.object({ ok: z.literal(true) }),
    status: 200,
    handle: async (req, res) => {
      await limitRate(`webhook:${req.ip}`, 600, 60);
      const { rawBody } = req as { rawBody?: Buffer };
      await spec.handler(rawBody ?? Buffer.alloc(0), req);
      res.json({ ok: true });
    },
  };
}

/** The other service asks whether a webhook address is ours, and wants a word of its own back as plain text. */
export function handshakeRoute(spec: {
  path: `/webhooks/${string}`;
  summary: string;
  handler: (query: Record<string, unknown>) => string;
}): RouteInfo {
  return {
    ...spec,
    method: 'get',
    scope: 'public',
    response: z.string(),
    status: 200,
    handle: async (req, res) => {
      await limitRate(`webhook:${req.ip}`, 600, 60);
      const answer = spec.handler(req.query);
      res.type('text/plain').send(answer);
    },
  };
}

/** For `express.json`: keeps the bytes of a webhook, which its signature covers. */
export function keepRawBody(req: IncomingMessage, _res: unknown, body: Buffer): void {
  if (req.url?.startsWith('/api/v1/webhooks/')) (req as { rawBody?: Buffer }).rawBody = body;
}

export function userRoute<
  P extends Shape = z.ZodUndefined,
  Q extends Shape = z.ZodUndefined,
  B extends Shape = z.ZodUndefined,
  R extends Shape = Shape,
>(
  spec: Common<P, Q, B, R> & {
    /** Also for a support employee, who is not a user. */
    forSupport?: boolean;
    handler: (ctx: UserContext<P, Q, B>) => Promise<z.input<R>>;
  },
): RouteInfo {
  const status = spec.status ?? 200;
  return {
    ...spec,
    scope: 'user',
    status,
    handle: async (req, res) => {
      const session = await requireSession(req);
      res.locals.userId = session.userId;
      if (session.support && !spec.forSupport) throw new AppError('support_read_only', 'Support can only look');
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
    /** Any one of these is enough. `null` means any member of the company. */
    permission: Permission | readonly Permission[] | null;
    /** A calculation that saves nothing, sent as POST because its input is long. */
    calculates?: boolean;
    /** A change that also works when the company has not paid, such as taking data out. */
    whenUnpaid?: boolean;
    /** Refused when the company's plan leaves this out. */
    feature?: Feature;
    /** The request body is a file of this type. */
    upload?: FileType;
    /** The answer is a file; use `downloadSchema` as the response. */
    download?: { contentType: string };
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
      if (session.support && (isWrite(spec.method) || spec.download)) {
        throw new AppError('support_read_only', 'Support can only look');
      }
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
      const file = spec.upload ? await readUpload(req, res, spec.upload) : Buffer.alloc(0);
      const actor = { userId: session.userId, requestId: requestIdOf(res) };

      const result = await withTenant(tenantId, actor, async (tx) => {
        const permissions = session.support
          ? await supportPermissions(tx, tenantId, session.support)
          : await loadPermissions(tx, session.userId);
        // Same answer whether the company does not exist or is someone else's.
        if (!permissions) throw notFound();
        if (!hasAny(permissions, spec.permission)) {
          throw new AppError('forbidden', 'Your role does not allow this');
        }
        if (isWrite(spec.method) && !spec.calculates && !spec.whenUnpaid) await assertPaid(tx, tenantId, spec.feature);
        const work = async () => ({
          status,
          body: spec.response.parse(
            await spec.handler({ ...input, file, actor, tx, tenantId, permissions }),
          ),
        });
        if (!isWrite(spec.method) || spec.calculates) return { ...(await work()), replayed: false };
        const hash = hashRequest([
          session.userId,
          spec.method,
          req.path,
          input.body ?? null,
          ...(spec.upload ? [input.query, createHash('sha256').update(file).digest('hex')] : []),
        ]);
        return once(tx, { tenantId, key, hash }, work);
      });
      if (spec.download) {
        const file = downloadSchema.parse(result.body);
        res.attachment(file.fileName).type(spec.download.contentType).send(await contentOf(file));
        return;
      }
      if (result.replayed) res.setHeader('Idempotency-Replayed', 'true');
      res.status(result.status).json(result.body);
    },
  };
}

const hasAny = (held: ReadonlySet<Permission>, needed: Permission | readonly Permission[] | null) =>
  needed === null || [needed].flat().some((permission) => held.has(permission));

/** Read only after the session check, so strangers cannot make us buffer large files. */
async function readUpload(req: Request, res: Response, type: FileType): Promise<Buffer> {
  const read = express.raw({ type: type.contentType, limit: type.maxBytes });
  await new Promise<void>((resolve, reject) => {
    read(req, res, (error?: unknown) => {
      if (!error) resolve();
      else if (error instanceof Error && 'status' in error && error.status === 413) {
        reject(new AppError('file_too_big', 'This file is too big'));
      } else reject(error instanceof Error ? error : new Error('Upload failed'));
    });
  });
  if (!Buffer.isBuffer(req.body)) throw new AppError(type.wrongType ?? 'file_not_excel', `Send a file of the type ${type.contentType}`);
  return req.body;
}

export function mountRoutes(app: Express, routes: readonly RouteInfo[]): void {
  for (const route of routes) {
    const path = `/api/v1${route.path.replaceAll(/\{(\w+)\}/g, ':$1')}`;
    app[route.method](path, (req, res) => {
      res.locals.route = route.path;
      return route.handle(req, res);
    });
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
    const ms = performance.now() - started;
    countRequest((res.locals.route as string | undefined) ?? 'other', req.method, res.statusCode, ms);
    logger.info(
      {
        requestId,
        tenantId: res.locals.tenantId as string | undefined,
        userId: res.locals.userId as string | undefined,
        ...(res.locals.support ? { support: true } : {}),
        method: req.method,
        // Path only: query strings can hold login codes.
        path: req.originalUrl.split('?')[0],
        status: res.statusCode,
        ms: Math.round(ms),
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
  const rule = ERROR_CODES.find((code) => code === brokenRule(error));
  if (error instanceof AppError) known = error;
  else if (rule) known = new AppError(rule, 'The database refused this');
  else if (isUniqueViolation(error)) known = new AppError('conflict', 'Someone changed this first');
  else if (isBrokenReference(error)) {
    known = new AppError('validation_failed', 'Something this refers to does not exist');
  } else if (isBadRequest(error)) known = new AppError('validation_failed', 'Not a valid request');
  else {
    reportError('api', error, { requestId, tenantId: res.locals.tenantId as string | undefined });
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
