import { createHash, randomBytes } from 'node:crypto';
import type { Locale } from '@erp/shared';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { config } from '../../kernel/config.ts';
import { type Actor, withLoginEmail, withUser } from '../../kernel/db.ts';
import { AppError } from '../../kernel/errors.ts';
import { logger } from '../../kernel/logger.ts';
import { sendMail } from '../../kernel/mail.ts';
import { assertNotLeaked, assertStrong, checkPassword, hashPassword } from '../../kernel/password.ts';
import { limitRate } from '../../kernel/rate-limit.ts';
import { redis } from '../../kernel/redis.ts';
import {
  clearSessionCookie,
  createSession,
  destroySession,
  readCookie,
  revokeSessions,
  SESSION_COOKIE,
  type SessionData,
  setSessionCookie,
} from '../../kernel/session.ts';
import { isInvited } from './invitations.ts';
import { checkSecondStep, hasSecondStep } from './second-step.ts';

/**
 * An account is created only when someone opens the link sent to its address, so every account
 * has a confirmed email, and nobody can set a password on an address they do not control.
 */
const LINK_MINUTES = 60;

const linkSchema = z.object({
  email: z.string(),
  /** Missing when the link is for an account that already exists. */
  name: z.string().optional(),
  locale: z.enum(['en', 'hi']),
  returnTo: z.string(),
  privacyVersion: z.string().optional(),
});
type Link = z.infer<typeof linkSchema>;

const linkKey = (token: string) => `link:${createHash('sha256').update(token).digest('hex')}`;

const findUser = (email: string) =>
  withLoginEmail(email, (tx) => tx.appUser.findUnique({ where: { email } }));

async function createLink(link: Link): Promise<string> {
  const token = randomBytes(32).toString('base64url');
  await redis.set(linkKey(token), JSON.stringify(link), 'EX', LINK_MINUTES * 60);
  const url = new URL('/set-password', config.WEB_ORIGIN);
  // In the fragment, which browsers do not send to servers or put in logs.
  url.hash = token;
  return url.href;
}

interface LinkRequest {
  email: string;
  locale: Locale;
  returnTo: string;
}

const limitLinks = (email: string) => limitRate(`link:${email}`, 5, 3600);

/** During a pilot only the chosen people may start a company. */
const mayStart = (email: string) => config.SIGN_UP_EMAILS.length === 0 || config.SIGN_UP_EMAILS.includes(email);

export async function assertMayStart(actor: Actor): Promise<void> {
  const user = await withUser(actor, (tx) => tx.appUser.findUniqueOrThrow({ where: { id: actor.userId } }));
  if (!mayStart(user.email)) throw new AppError('sign_up_closed', 'New companies are not open to everyone yet');
}

/** The answer is the same whether or not the account exists; only the email differs. */
export async function signUp(
  request: LinkRequest & { name: string; privacyVersion: string; invitation?: string | undefined },
): Promise<void> {
  const { email, name, locale, returnTo, privacyVersion, invitation } = request;
  await limitLinks(email);
  const user = await findUser(email);
  if (!user && !mayStart(email) && !(invitation && (await isInvited(invitation, email)))) {
    return sendMail({ to: email, ...MAIL[locale].closed('') });
  }
  const link = await createLink({ email, locale, returnTo, ...(user ? {} : { name, privacyVersion }) });
  await sendMail({ to: email, ...MAIL[locale][user ? 'existing' : 'welcome'](link) });
}

export async function forgotPassword({ email, locale, returnTo }: LinkRequest): Promise<void> {
  await limitLinks(email);
  const user = await findUser(email);
  const mail = user
    ? MAIL[locale].reset(await createLink({ email, locale, returnTo }))
    : MAIL[locale].unknown(new URL('/sign-up', config.WEB_ORIGIN).href);
  await sendMail({ to: email, ...mail });
}

export async function setPassword(
  req: Request,
  res: Response,
  input: { token: string; password: string },
): Promise<{ returnTo: string; signedIn: boolean }> {
  const key = linkKey(input.token);
  const invalid = () => new AppError('link_invalid', 'This link has expired or was already used');
  const raw = await redis.get(key);
  if (!raw) throw invalid();
  const link = linkSchema.parse(JSON.parse(raw));
  assertStrong(input.password, { email: link.email, name: link.name ?? '' });
  await assertNotLeaked(input.password);
  // The link is used up only once the password is acceptable, and only by one request.
  if ((await redis.del(key)) === 0) throw invalid();

  const userId = await saveAccount(link, await hashPassword(input.password));
  if (!userId) throw invalid();
  await revokeSessions(userId);
  logger.info({ userId }, 'password set');
  // An email alone must not replace the second step.
  if (await hasSecondStep(userId)) return { returnTo: link.returnTo, signedIn: false };
  await startSession(req, res, userId);
  return { returnTo: link.returnTo, signedIn: true };
}

/** Creates the account if the link was for a new one, and sets its password. */
export async function saveAccount(
  account: { email: string; name?: string | undefined; locale: Locale; privacyVersion?: string | undefined },
  passwordHash: string,
): Promise<string | undefined> {
  const { email, name, locale, privacyVersion } = account;
  const privacy = privacyVersion ? { privacyVersion, privacyAt: new Date() } : {};
  const user = await withLoginEmail(email, (tx) =>
    name === undefined
      ? tx.appUser.findUnique({ where: { email } })
      : // Two links for one new address may both be opened; the second finds the account.
        tx.appUser.upsert({ where: { email }, create: { email, name, locale, ...privacy }, update: {} }),
  );
  if (!user) return undefined;
  await withUser({ userId: user.id }, (tx) =>
    tx.userCredential.upsert({
      where: { userId: user.id },
      create: { userId: user.id, passwordHash },
      update: { passwordHash, updatedAt: new Date() },
    }),
  );
  return user.id;
}

export async function signIn(
  req: Request,
  res: Response,
  { email, password, code }: { email: string; password: string; code?: string | undefined },
): Promise<void> {
  // The first limit slows one attacker without locking the owner out from elsewhere. The
  // second caps guessing that is spread over many addresses.
  await limitRate(`sign-in:${email}:${req.ip}`, 10, 15 * 60);
  await limitRate(`sign-in:${email}`, 100, 60 * 60);
  const user = await findUser(email);
  const credential = user
    ? await withUser({ userId: user.id }, (tx) =>
        tx.userCredential.findUnique({ where: { userId: user.id } }),
      )
    : null;
  const correct = await checkPassword(password, credential?.passwordHash);
  if (!user || !correct) {
    logger.warn({ userId: user?.id, ip: req.ip }, 'sign-in refused');
    throw new AppError('sign_in_failed', 'Email or password is not right');
  }
  try {
    await checkSecondStep(user.id, code);
  } catch (error) {
    // Someone knows the password. Worth seeing in the log, also when it is only a mistyped code.
    if (code) logger.warn({ userId: user.id, ip: req.ip }, 'second step refused');
    throw error;
  }
  await startSession(req, res, user.id);
  logger.info({ userId: user.id, ip: req.ip }, 'signed in');
}

export async function startSession(req: Request, res: Response, userId: string, support?: SessionData['support']): Promise<void> {
  // Always a new id, so an id planted in the browser before sign-in is worthless.
  const previous = readCookie(req, SESSION_COOKIE);
  if (previous) await destroySession(previous);
  setSessionCookie(res, await createSession(userId, support));
}

export async function signOut(req: Request, res: Response): Promise<void> {
  const id = readCookie(req, SESSION_COOKIE);
  if (id) await destroySession(id);
  clearSessionCookie(res);
}

type Template = (link: string) => { subject: string; text: string };
const MAIL: Record<Locale, Record<'welcome' | 'existing' | 'reset' | 'closed' | 'unknown', Template>> = {
  en: {
    welcome: (link) => ({
      subject: 'Finish creating your ERP account',
      text: `Open this link to confirm your email and choose a password:\n${link}\n\nThe link works once, for ${LINK_MINUTES} minutes. If you did not ask for this, you can ignore it.\n`,
    }),
    existing: (link) => ({
      subject: 'You already have an ERP account',
      text: `Someone, probably you, tried to create an account with this email. You already have one, so you can just sign in.\n\nForgot your password? Set a new one here:\n${link}\n\nThe link works once, for ${LINK_MINUTES} minutes. If this was not you, you can ignore it.\n`,
    }),
    reset: (link) => ({
      subject: 'Set a new ERP password',
      text: `Open this link to choose a new password:\n${link}\n\nThe link works once, for ${LINK_MINUTES} minutes. If you did not ask for this, you can ignore it: your password has not changed.\n`,
    }),
    closed: () => ({
      subject: 'ERP is not open to everyone yet',
      text: `Someone, probably you, tried to create an account with this email. ERP is being tried by a few companies first, so no account was made.\n\nDoes your company use it already? Ask the owner for an invitation, and open the link in that email. If this was not you, you can ignore it.\n`,
    }),
    unknown: (link) => ({
      subject: 'No ERP account for this email',
      text: `Someone, probably you, asked for a new password, but this email has no account. You may have used another address.\n\nTo create an account:\n${link}\n`,
    }),
  },
  hi: {
    welcome: (link) => ({
      subject: 'अपना ERP खाता पूरा करें',
      text: `ईमेल पक्का करने और पासवर्ड चुनने के लिए यह लिंक खोलें:\n${link}\n\nलिंक एक ही बार और ${LINK_MINUTES} मिनट तक चलेगा। अगर यह आपने नहीं माँगा, तो इसे अनदेखा करें।\n`,
    }),
    existing: (link) => ({
      subject: 'आपका ERP खाता पहले से है',
      text: `किसी ने, शायद आपने, इस ईमेल से खाता बनाने की कोशिश की। आपका खाता पहले से है, इसलिए सीधे साइन इन करें।\n\nपासवर्ड भूल गए? यहाँ नया पासवर्ड बनाएँ:\n${link}\n\nलिंक एक ही बार और ${LINK_MINUTES} मिनट तक चलेगा। अगर यह आप नहीं थे, तो इसे अनदेखा करें।\n`,
    }),
    reset: (link) => ({
      subject: 'नया ERP पासवर्ड बनाएँ',
      text: `नया पासवर्ड चुनने के लिए यह लिंक खोलें:\n${link}\n\nलिंक एक ही बार और ${LINK_MINUTES} मिनट तक चलेगा। अगर यह आपने नहीं माँगा, तो इसे अनदेखा करें: आपका पासवर्ड नहीं बदला है।\n`,
    }),
    closed: () => ({
      subject: 'ERP अभी सबके लिए खुला नहीं है',
      text: `किसी ने, शायद आपने, इस ईमेल से खाता बनाने की कोशिश की। ERP को अभी कुछ ही कंपनियाँ आज़मा रही हैं, इसलिए खाता नहीं बना।\n\nक्या आपकी कंपनी इसे इस्तेमाल करती है? मालिक से निमंत्रण माँगें और उस ईमेल का लिंक खोलें। अगर यह आप नहीं थे, तो इसे अनदेखा करें।\n`,
    }),
    unknown: (link) => ({
      subject: 'इस ईमेल का कोई ERP खाता नहीं है',
      text: `किसी ने, शायद आपने, नया पासवर्ड माँगा, पर इस ईमेल का कोई खाता नहीं है। शायद आपने दूसरा ईमेल इस्तेमाल किया था।\n\nखाता बनाने के लिए:\n${link}\n`,
    }),
  },
};
