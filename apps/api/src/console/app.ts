import { createHash, randomBytes } from 'node:crypto';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import helmet from 'helmet';
import { z } from 'zod';
import { config } from '../kernel/config.ts';
import { decryptField } from '../kernel/crypto.ts';
import { AppError } from '../kernel/errors.ts';
import { requestContext } from '../kernel/http.ts';
import { logger } from '../kernel/logger.ts';
import { checkPassword } from '../kernel/password.ts';
import { limitRate } from '../kernel/rate-limit.ts';
import { redis } from '../kernel/redis.ts';
import { readCookie } from '../kernel/session.ts';
import { reportError } from '../kernel/report-error.ts';
import { createPass } from '../kernel/support.ts';
import { checkCode } from '../kernel/totp.ts';
import { actionsPage, companiesPage, companyPage, type Draft, errorPage, passPage, ruleFormPage, ruleReviewPage, ruleSetPage, rulesPage, signInPage, type Viewer } from './pages.ts';
import { changes, FIELDS, isPast, KINDS, readForm, valuesFrom } from './rule-forms.ts';
import * as store from './store.ts';

/**
 * The staff console: a program of its own, on its own port, with its own accounts and its own database
 * role. Keep it off the public internet, behind the office network or a VPN.
 */
const IDLE_SECONDS = 30 * 60;
const ABSOLUTE_MS = 8 * 60 * 60 * 1000;
const secure = config.ADMIN_ORIGIN.startsWith('https://');
const COOKIE = secure ? '__Host-erp_staff' : 'erp_staff';
const cookieOptions = { httpOnly: true, secure, sameSite: 'strict', path: '/' } as const;
const keyOf = (id: string) => `staff-session:${createHash('sha256').update(id).digest('hex')}`;
const sessionSchema = z.object({
  staff: z.object({ id: z.uuid(), name: z.string() }),
  csrf: z.string(),
  startedAt: z.number(),
});

async function viewerOf(req: Request): Promise<Viewer | null> {
  const id = readCookie(req, COOKIE);
  const raw = id ? await redis.get(keyOf(id)) : null;
  if (!id || !raw) return null;
  const session = sessionSchema.parse(JSON.parse(raw));
  // Someone who was switched off is out at once.
  if (Date.now() - session.startedAt > ABSOLUTE_MS || !(await store.isActive(session.staff.id))) return null;
  await redis.expire(keyOf(id), IDLE_SECONDS);
  return session;
}

const signInSchema = z.object({ email: z.string().trim().toLowerCase().max(200), password: z.string().max(200), code: z.string().max(10) });

async function signIn(req: Request, res: Response): Promise<void> {
  const { email, password, code } = signInSchema.parse(req.body);
  await limitRate(`staff-sign-in:${req.ip}`, 20, 15 * 60);
  await limitRate(`staff-sign-in:${email}`, 5, 15 * 60);
  const staff = await store.findStaff(email);
  const right = await checkPassword(password, staff?.password_hash);
  const step = staff && right ? checkCode(decryptField(staff.secret, staff.id), code, Number(staff.last_step)) : null;
  if (!staff || step === null || !(await store.useStep(staff.id, step))) {
    logger.warn({ ip: req.ip }, 'staff sign-in refused');
    res.status(401).send(signInPage('The email, password or code is not right.'));
    return;
  }
  logger.info({ staffId: staff.id, ip: req.ip }, 'staff signed in');
  const id = randomBytes(32).toString('base64url');
  const person = { id: staff.id, name: staff.name };
  const session = { staff: person, csrf: randomBytes(32).toString('base64url'), startedAt: Date.now() };
  await store.logSignIn(person);
  await redis.set(keyOf(id), JSON.stringify(session), 'EX', IDLE_SECONDS);
  res.cookie(COOKIE, id, cookieOptions).redirect(303, '/');
}

const companyId = (req: Request) => z.uuid().parse(req.params.id);

/** Rules for all companies: start from an earlier set, check, then add. */
function addRulePages(app: Express, viewer: (res: Response) => Viewer): void {
  const mayMakeUp = config.NODE_ENV !== 'production';
  const kindOf = (req: Request) => z.enum(KINDS).parse(req.params.kind);
  const draftOf = (req: Request): Draft => {
    const form = z.record(z.string(), z.string()).parse(req.body);
    const kind = kindOf(req);
    // Browsers send line ends as two characters.
    const values = Object.fromEntries(FIELDS[kind].map(({ path }) => [path, (form[path] ?? '').replaceAll('\r\n', '\n')]));
    return { kind, values, fictional: mayMakeUp && form.fictional === 'yes', mayMakeUp };
  };

  app.get('/rules', async (req, res) => {
    const added = z.string().regex(/^[A-Z0-9-]{3,40}$/).nullable().catch(null).parse(req.query.added ?? null);
    res.send(rulesPage(viewer(res), { tax: await store.listRules('tax'), payroll: await store.listRules('payroll') }, added));
  });
  app.get('/rules/:kind/new', async (req, res) => {
    const kind = kindOf(req);
    const from = (await store.listRules(kind)).find((row) => row.code === req.query.from);
    const values = from ? valuesFrom(kind, from.rules) : {};
    res.send(ruleFormPage(viewer(res), { kind, values, fictional: false, mayMakeUp }, []));
  });
  app.get('/rules/:kind/:code', async (req, res) => {
    const kind = kindOf(req);
    const row = (await store.listRules(kind)).find((one) => one.code === req.params.code);
    if (!row) throw new AppError('not_found', 'There is no such set.');
    res.send(ruleSetPage(viewer(res), kind, row));
  });
  app.post('/rules/:kind/edit', (req, res) => void res.send(ruleFormPage(viewer(res), draftOf(req), [])));

  /** The set, or what is wrong with it, including a code or a day that is taken. */
  const read = async ({ kind, values, fictional }: Draft) => {
    const sets = await store.listRules(kind);
    const result = readForm(kind, values, fictional);
    if (!result.rules) return { sets, rules: null, problems: result.problems };
    const problems = [
      ...(sets.some((row) => row.code === result.rules.code) ? [{ label: 'Code', message: 'Used already. Give a new one.' }] : []),
      ...(sets.some((row) => row.effective_from === result.rules.effectiveFrom) ? [{ label: 'In force from', message: 'Another set starts on this day.' }] : []),
    ];
    return { sets, rules: problems.length > 0 ? null : result.rules, problems };
  };
  app.post('/rules/:kind/check', async (req, res) => {
    const draft = draftOf(req);
    const { sets, rules, problems } = await read(draft);
    if (!rules) return void res.status(400).send(ruleFormPage(viewer(res), draft, problems));
    const previous = sets.find((row) => row.effective_from < rules.effectiveFrom);
    res.send(
      ruleReviewPage(viewer(res), draft, {
        code: rules.code,
        effectiveFrom: rules.effectiveFrom,
        previous: previous?.code ?? null,
        changes: changes(draft.kind, previous?.rules, rules),
        past: isPast(rules.effectiveFrom),
      }),
    );
  });
  app.post('/rules/:kind', async (req, res) => {
    const draft = draftOf(req);
    const { rules, problems } = await read(draft);
    if (!rules || (req.body as { checked?: unknown }).checked !== 'yes') return void res.status(400).send(ruleFormPage(viewer(res), draft, problems));
    await store.addRules(viewer(res).staff, draft.kind, rules);
    res.redirect(303, `/rules?added=${rules.code}`);
  });
}

export function createConsole(): Express {
  const app = express();
  app.set('trust proxy', config.TRUST_PROXY_HOPS);
  app.disable('x-powered-by');
  app.use(requestContext);
  // With helmet's own choice, no-referrer, browsers send no Origin with a form, and it is checked below.
  app.use(helmet({ referrerPolicy: { policy: 'same-origin' }, contentSecurityPolicy: { directives: { defaultSrc: ["'none'"], styleSrc: ["'unsafe-inline'"], scriptSrc: ["'none'"], formAction: ["'self'"], frameAncestors: ["'none'"], upgradeInsecureRequests: null } } }));
  app.use((_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });
  app.get('/health/ready', async (_req, res) => {
    await Promise.all([store.pingStore(), redis.ping()]);
    res.json({ ok: true });
  });
  // A set of rules is longer than any other form.
  app.use('/rules', express.urlencoded({ extended: false, limit: '200kb' }));
  app.use(express.urlencoded({ extended: false, limit: '10kb' }));
  app.use((req, _res, next) => {
    // Browsers send this with every form. A form on another site cannot pretend.
    if (req.method === 'POST' && req.get('origin') !== config.ADMIN_ORIGIN) throw new AppError('csrf_failed', 'Not from this site');
    next();
  });
  app.post('/sign-in', signIn);

  /** Every page below is for signed-in staff, and every form must carry their token. */
  app.use(async (req, res, next) => {
    const viewer = await viewerOf(req);
    if (!viewer) {
      if (req.method === 'GET') res.send(signInPage(null));
      else res.redirect(303, '/');
      return;
    }
    res.locals.viewer = viewer;
    if (req.method === 'POST' && (req.body as { csrf?: unknown }).csrf !== viewer.csrf) throw new AppError('csrf_failed', 'Reload the page first');
    next();
  });
  const viewer = (res: Response) => res.locals.viewer as Viewer;
  app.post('/sign-out', async (req, res) => {
    await redis.del(keyOf(readCookie(req, COOKIE) ?? ''));
    res.clearCookie(COOKIE, cookieOptions).redirect(303, '/');
  });
  app.get('/', async (req, res) => {
    const q = z.string().max(100).catch('').parse(req.query.q);
    res.send(companiesPage(viewer(res), await store.listCompanies(q), q));
  });
  app.get('/actions', async (_req, res) => void res.send(actionsPage(viewer(res), await store.listActions(null))));
  addRulePages(app, viewer);
  app.get('/companies/:id', async (req, res) => void res.send(companyPage(viewer(res), await store.getCompany(companyId(req)))));
  app.post('/companies/:id/trial', async (req, res) => {
    const { days, reason } = z.object({ days: z.enum(['7', '14', '30']), reason: z.string().trim().min(3).max(200) }).parse(req.body);
    await store.extendTrial(viewer(res).staff, companyId(req), Number(days), reason);
    res.redirect(303, `/companies/${companyId(req)}`);
  });
  app.post('/companies/:id/retry', async (req, res) => {
    await store.retryJobs(viewer(res).staff, companyId(req));
    res.redirect(303, `/companies/${companyId(req)}`);
  });
  app.post('/companies/:id/support', async (req, res) => {
    const { accessId } = z.object({ accessId: z.uuid() }).parse(req.body);
    const { staff } = viewer(res);
    const tenantId = companyId(req);
    await store.openSupport(staff, tenantId, accessId);
    const pass = await createPass({ staffId: staff.id, staffName: staff.name, tenantId, accessId });
    // After the #, so it never reaches a server log.
    res.send(passPage(viewer(res), `${config.WEB_ORIGIN}/support#${pass}`));
  });
  app.use((_req, res) => void res.status(404).send(errorPage(viewer(res), 'There is no such page.')));
  app.use((error: unknown, req: Request, res: Response, _next: NextFunction) => {
    const known = error instanceof AppError ? error : error instanceof z.ZodError ? new AppError('validation_failed', 'Something in the form is not right.') : null;
    if (!known) reportError('console', error, { path: req.path, requestId: res.locals.requestId as string | undefined });
    res.status(known?.status ?? 500).send(errorPage((res.locals.viewer as Viewer | undefined) ?? null, known?.message ?? 'Something went wrong. It was written to the log.'));
  });
  return app;
}
