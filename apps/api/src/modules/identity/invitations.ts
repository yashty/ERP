import { createHmac, timingSafeEqual } from 'node:crypto';
import type { RoleCode } from '@erp/shared';
import { validate as isUuid } from 'uuid';
import { config } from '../../kernel/config.ts';
import { type Actor, type Tx, withTenant, withUser } from '../../kernel/db.ts';
import { assertPaid, assertSeats } from '../../kernel/entitlements.ts';
import { AppError, notFound } from '../../kernel/errors.ts';
import { sendMail } from '../../kernel/mail.ts';
import { emit } from '../../kernel/outbox.ts';
import { assignRoles } from './members.ts';

const VALID_DAYS = 7;
const NIL = '00000000-0000-0000-0000-000000000000';

/**
 * The link's secret is computed from the invitation id, so it is never stored: not in the
 * database, the job queue or the logs.
 */
export function invitationToken(tenantId: string, invitationId: string): string {
  const signature = createHmac('sha256', config.APP_SECRET)
    .update(`invitation:${tenantId}:${invitationId}`)
    .digest('base64url');
  return `${tenantId}.${invitationId}.${signature}`;
}

function readToken(token: string): { tenantId: string; invitationId: string } {
  const [tenantId = '', invitationId = ''] = token.split('.');
  if (isUuid(tenantId) && isUuid(invitationId)) {
    const expected = Buffer.from(invitationToken(tenantId, invitationId));
    const given = Buffer.from(token);
    if (expected.length === given.length && timingSafeEqual(expected, given)) {
      return { tenantId, invitationId };
    }
  }
  throw invalid();
}

const invalid = () =>
  new AppError('invitation_invalid', 'This invitation has expired or was cancelled');

export async function listInvitations(tx: Tx, tenantId: string) {
  const rows = await tx.invitation.findMany({
    where: { tenantId, status: 'pending' },
    orderBy: { createdAt: 'desc' },
  });
  return rows.map((row) => ({
    id: row.id,
    email: row.email,
    roles: row.roleCodes as RoleCode[],
    expiresAt: row.expiresAt.toISOString(),
    expired: row.expiresAt <= new Date(),
  }));
}

export async function invite(
  tx: Tx,
  tenantId: string,
  actor: Actor,
  input: { email: string; roles: RoleCode[] },
) {
  const member = await tx.membership.findFirst({
    where: { tenantId, status: 'active', user: { email: input.email } },
  });
  if (member) throw new AppError('already_member', 'This person is already in the company');

  await tx.invitation.updateMany({
    where: { tenantId, email: input.email, status: 'pending', expiresAt: { lte: new Date() } },
    data: { status: 'cancelled' },
  });
  if (await tx.invitation.count({ where: { tenantId, email: input.email, status: 'pending' } })) {
    throw new AppError('already_invited', 'This person already has an invitation');
  }
  const row = await tx.invitation.create({
    data: {
      tenantId,
      email: input.email,
      roleCodes: input.roles,
      expiresAt: new Date(Date.now() + VALID_DAYS * 24 * 60 * 60 * 1000),
      createdBy: actor.userId,
    },
  });
  await assertSeats(tx, tenantId);
  await emit(tx, { tenantId, actorId: actor.userId }, 'invitation.created', { invitationId: row.id });
  return {
    id: row.id,
    email: row.email,
    roles: input.roles,
    expiresAt: row.expiresAt.toISOString(),
    expired: false,
  };
}

export async function cancelInvitation(tx: Tx, tenantId: string, id: string): Promise<void> {
  const { count } = await tx.invitation.updateMany({
    where: { tenantId, id, status: 'pending' },
    data: { status: 'cancelled' },
  });
  if (count === 0) throw notFound();
}

/** Whether this link still invites this address, asked before the person has an account. */
export async function isInvited(token: string, email: string): Promise<boolean> {
  let ids: ReturnType<typeof readToken>;
  try {
    ids = readToken(token);
  } catch {
    return false;
  }
  const { tenantId, invitationId } = ids;
  return withTenant(tenantId, { userId: NIL }, async (tx) => {
    const where = { tenantId, id: invitationId, email, status: 'pending', expiresAt: { gt: new Date() } };
    return (await tx.invitation.count({ where })) > 0;
  });
}

export async function acceptInvitation(actor: Actor, token: string) {
  const { tenantId, invitationId } = readToken(token);
  const user = await withUser(actor, (tx) =>
    tx.appUser.findUniqueOrThrow({ where: { id: actor.userId } }),
  );
  return withTenant(tenantId, actor, async (tx) => {
    // Wait for a simultaneous accept or cancel to finish.
    await tx.$queryRaw`SELECT 1 FROM invitation WHERE id = ${invitationId}::uuid FOR UPDATE`;
    const invitation = await tx.invitation.findFirst({ where: { tenantId, id: invitationId } });
    if (!invitation || invitation.status === 'cancelled') throw invalid();
    if (invitation.email !== user.email) {
      throw new AppError('invitation_wrong_email', 'This invitation is for another email address');
    }
    const company = await tx.tenant.findUniqueOrThrow({ where: { id: tenantId } });
    const summary = { id: company.id, name: company.name };
    const existing = await tx.membership.findFirst({ where: { tenantId, userId: user.id } });
    if (existing?.status === 'active') return summary;
    if (invitation.status !== 'pending' || invitation.expiresAt <= new Date()) throw invalid();

    const membership = existing
      ? await tx.membership.update({
          where: { tenantId_id: { tenantId, id: existing.id } },
          data: { status: 'active' },
        })
      : await tx.membership.create({
          data: { tenantId, userId: user.id, createdBy: invitation.createdBy },
        });
    await assignRoles(tx, tenantId, membership.id, invitation.roleCodes as RoleCode[]);
    await tx.invitation.update({
      where: { tenantId_id: { tenantId, id: invitationId } },
      data: { status: 'accepted' },
    });
    await assertPaid(tx, tenantId);
    await assertSeats(tx, tenantId);
    return summary;
  });
}

const MAIL = {
  en: (company: string, link: string) => ({
    subject: `Join ${company} on ERP`,
    text: `You have been invited to work with ${company} on ERP.\n\nOpen this link to join:\n${link}\n\nThe link works for ${VALID_DAYS} days. If you did not expect this email, you can ignore it.\n`,
  }),
  hi: (company: string, link: string) => ({
    subject: `ERP पर ${company} से जुड़ें`,
    text: `आपको ERP पर ${company} के साथ काम करने के लिए बुलाया गया है।\n\nजुड़ने के लिए यह लिंक खोलें:\n${link}\n\nलिंक ${VALID_DAYS} दिन तक चलेगा। अगर आपको इस ईमेल की उम्मीद नहीं थी, तो इसे अनदेखा करें।\n`,
  }),
};

/** Job handler for `invitation.created`. */
export async function sendInvitationMail(
  tx: Tx,
  tenantId: string,
  payload: { invitationId: string },
): Promise<void> {
  const invitation = await tx.invitation.findFirst({
    where: { tenantId, id: payload.invitationId, status: 'pending' },
  });
  if (!invitation) return;
  const company = await tx.tenant.findUniqueOrThrow({ where: { id: tenantId } });
  // The person invited may not have an account yet, so use the inviter's language.
  const inviter = await tx.appUser.findUnique({ where: { id: invitation.createdBy } });
  const link = new URL('/invite', config.WEB_ORIGIN);
  // In the fragment, which browsers do not send to servers or put in logs.
  link.hash = invitationToken(tenantId, invitation.id);
  const mail = MAIL[inviter?.locale === 'hi' ? 'hi' : 'en'](company.name, link.href);
  await sendMail({ to: invitation.email, ...mail });
}
