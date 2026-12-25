import {
  acceptInvitationSchema,
  companySchema,
  companySummarySchema,
  acceptPrivacySchema,
  allowSupportSchema,
  clientErrorSchema,
  confirmSecondStepSchema,
  createCompanySchema,
  deleteAccountSchema,
  createInvitationSchema,
  forgotPasswordSchema,
  invitationSchema,
  type Locale,
  memberSchema,
  PRIVACY_VERSION,
  recoveryCodesSchema,
  returnPathSchema,
  secondStepSchema,
  secondStepSetupSchema,
  sessionSchema,
  setPasswordSchema,
  signInSchema,
  signUpSchema,
  startSecondStepSchema,
  stopSecondStepSchema,
  supportAccessSchema,
  updateCompanySchema,
  updateMemberSchema,
  updateProfileSchema,
} from '@erp/shared';
import { z } from 'zod';
import { withTenant, withUser } from '../../kernel/db.ts';
import { AppError } from '../../kernel/errors.ts';
import { companyRoute, publicRoute, type RouteInfo, userRoute } from '../../kernel/http.ts';
import { limitRate } from '../../kernel/rate-limit.ts';
import { reportError } from '../../kernel/report-error.ts';
import type { SessionData } from '../../kernel/session.ts';
import { activeAccess } from '../../kernel/support.ts';
import { assertMayStart, forgotPassword, setPassword, signIn, signOut, signUp } from './accounts.ts';
import { createCompany, getCompany, renameCompany } from './companies.ts';
import { acceptInvitation, cancelInvitation, invite, listInvitations } from './invitations.ts';
import { changeRoles, listMembers, loadPermissions, removeMember } from './members.ts';
import { deleteAccount } from './deletion.ts';
import { confirmSecondStep, secondStepStatus, startSecondStep, stopSecondStep } from './second-step.ts';
import { allowSupport, listSupportAccess, openSupportSession, withdrawSupport } from './support.ts';

const done = z.object({ ok: z.literal(true) });
const OK = { ok: true } as const;
/** Leaves out what was not sent. */
const defined = (body: { name?: string | undefined; locale?: 'en' | 'hi' | undefined }) => ({
  ...(body.name === undefined ? {} : { name: body.name }),
  ...(body.locale === undefined ? {} : { locale: body.locale }),
});

const accessId = z.object({ accessId: z.uuid() });

function supportSession(support: NonNullable<SessionData['support']>, staffId: string, csrfToken: string) {
  return withTenant(support.tenantId, { userId: staffId }, async (tx) => {
    const access = await activeAccess(tx, support.tenantId, support.accessId);
    if (!access) throw new AppError('not_signed_in', 'The permission has ended');
    const company = await tx.tenant.findUniqueOrThrow({ where: { id: support.tenantId } });
    return {
      user: { id: staffId, name: support.staffName, email: '', locale: 'en' as const },
      csrfToken,
      companies: [{ id: company.id, name: company.name }],
      privacyAccepted: true,
      support: { until: access.expiresAt.toISOString() },
    };
  });
}
const memberId = z.object({ memberId: z.uuid() });
const invitationId = z.object({ invitationId: z.uuid() });

export const identityRoutes: RouteInfo[] = [
  publicRoute({
    method: 'post',
    path: '/auth/sign-up',
    summary: 'Email a link to finish creating an account',
    body: signUpSchema,
    response: done,
    handler: async ({ body }) => {
      await signUp(body);
      return OK;
    },
  }),
  publicRoute({
    method: 'post',
    path: '/auth/forgot-password',
    summary: 'Email a link to set a new password',
    body: forgotPasswordSchema,
    response: done,
    handler: async ({ body }) => {
      await forgotPassword(body);
      return OK;
    },
  }),
  publicRoute({
    method: 'post',
    path: '/auth/set-password',
    summary: 'Use an emailed link: set the password and sign in',
    body: setPasswordSchema,
    response: z.object({
      returnTo: returnPathSchema,
      /** False when two-step login is on: the person must sign in as usual. */
      signedIn: z.boolean(),
    }),
    handler: ({ body, req, res }) => setPassword(req, res, body),
  }),
  publicRoute({
    method: 'post',
    path: '/auth/sign-in',
    summary: 'Sign in with email and password',
    body: signInSchema,
    response: done,
    handler: async ({ body, req, res }) => {
      await signIn(req, res, body);
      return OK;
    },
  }),
  publicRoute({
    method: 'post',
    path: '/auth/support',
    summary: 'Swap a pass from the staff console for a session that can only look',
    body: z.strictObject({ token: z.string().min(1).max(100) }),
    response: z.object({ companyId: z.uuid() }),
    handler: ({ body, req, res }) => openSupportSession(req, res, body.token),
  }),
  userRoute({
    method: 'post',
    path: '/auth/sign-out',
    summary: 'Sign out of this browser',
    forSupport: true,
    response: done,
    handler: async ({ req, res }) => {
      await signOut(req, res);
      return OK;
    },
  }),
  userRoute({
    method: 'get',
    path: '/session',
    summary: 'The signed-in person and their companies',
    forSupport: true,
    response: sessionSchema,
    handler: ({ actor, session }) => {
      const { support, csrfToken } = session;
      if (support) return supportSession(support, session.userId, csrfToken);
      return withUser(actor, async (tx) => {
        const user = await tx.appUser.findUniqueOrThrow({ where: { id: actor.userId } });
        const companies = await tx.tenant.findMany({ orderBy: { name: 'asc' } });
        return {
          user: {
            id: user.id,
            name: user.name,
            email: user.email,
            locale: user.locale as Locale,
          },
          csrfToken: session.csrfToken,
          companies: companies.map(({ id, name }) => ({ id, name })),
          privacyAccepted: user.privacyVersion === PRIVACY_VERSION,
          support: null,
        };
      });
    },
  }),
  userRoute({
    method: 'post',
    path: '/account/privacy',
    summary: 'Agree to the current privacy notice',
    body: acceptPrivacySchema,
    response: done,
    handler: ({ actor, body }) =>
      withUser(actor, async (tx) => {
        await tx.appUser.update({ where: { id: actor.userId }, data: { privacyVersion: body.privacyVersion, privacyAt: new Date() } });
        return OK;
      }),
  }),
  userRoute({
    method: 'post',
    path: '/account/delete',
    summary: 'Delete your own account. Companies keep their records',
    body: deleteAccountSchema,
    response: done,
    handler: async ({ actor, body }) => {
      await deleteAccount(actor, body);
      return OK;
    },
  }),
  publicRoute({
    method: 'post',
    path: '/client-errors',
    summary: 'An error in the browser, for our developers',
    body: clientErrorSchema,
    response: done,
    handler: async ({ body, req, res }) => {
      await limitRate(`client-error:${req.ip}`, 20, 600);
      const error = Object.assign(new Error(body.message), { stack: body.stack });
      reportError('browser', error, { path: body.path, requestId: res.locals.requestId as string });
      return OK;
    },
  }),
  userRoute({
    method: 'get',
    path: '/account/second-step',
    summary: 'Whether two-step login is on',
    response: secondStepSchema,
    handler: ({ actor }) => secondStepStatus(actor),
  }),
  userRoute({
    method: 'post',
    path: '/account/second-step/start',
    summary: 'Get a secret for an authenticator app. It counts only after one code from it',
    body: startSecondStepSchema,
    response: secondStepSetupSchema,
    handler: ({ actor, body }) => startSecondStep(actor, body.password),
  }),
  userRoute({
    method: 'post',
    path: '/account/second-step/confirm',
    summary: 'Turn two-step login on. The recovery codes are shown only here',
    body: confirmSecondStepSchema,
    response: recoveryCodesSchema,
    handler: ({ actor, body }) => confirmSecondStep(actor, body.code),
  }),
  userRoute({
    method: 'post',
    path: '/account/second-step/stop',
    summary: 'Turn two-step login off',
    body: stopSecondStepSchema,
    response: done,
    handler: async ({ actor, body }) => {
      await stopSecondStep(actor, body);
      return OK;
    },
  }),
  userRoute({
    method: 'put',
    path: '/profile',
    summary: 'Change your name or language',
    body: updateProfileSchema,
    response: done,
    handler: ({ actor, body }) =>
      withUser(actor, async (tx) => {
        await tx.appUser.update({ where: { id: actor.userId }, data: defined(body) });
        return OK;
      }),
  }),
  userRoute({
    method: 'post',
    path: '/companies',
    summary: 'Create a company',
    body: createCompanySchema,
    response: companySummarySchema,
    status: 201,
    handler: async ({ actor, body, idempotencyKey }) => {
      await limitRate(`create-company:${actor.userId}`, 20, 3600);
      await assertMayStart(actor);
      return createCompany(actor, body.name, idempotencyKey);
    },
  }),
  userRoute({
    method: 'post',
    path: '/invitations/accept',
    summary: 'Join a company using an invitation link',
    body: acceptInvitationSchema,
    response: companySummarySchema,
    handler: ({ actor, body }) => acceptInvitation(actor, body.token),
  }),

  companyRoute(loadPermissions, {
    method: 'get',
    path: '/companies/{companyId}',
    summary: 'Company name and what the caller may do',
    permission: null,
    response: companySchema,
    handler: ({ tx, tenantId, permissions }) => getCompany(tx, tenantId, permissions),
  }),
  companyRoute(loadPermissions, {
    method: 'put',
    path: '/companies/{companyId}',
    summary: 'Rename the company',
    permission: 'company.manage',
    body: updateCompanySchema,
    response: companySchema,
    handler: async ({ tx, tenantId, permissions, body }) => {
      await renameCompany(tx, tenantId, body);
      return getCompany(tx, tenantId, permissions);
    },
  }),
  companyRoute(loadPermissions, {
    method: 'get',
    path: '/companies/{companyId}/members',
    summary: 'People in the company',
    permission: 'users.view',
    response: z.array(memberSchema),
    handler: ({ tx, tenantId, actor }) => listMembers(tx, tenantId, actor.userId),
  }),
  companyRoute(loadPermissions, {
    method: 'put',
    path: '/companies/{companyId}/members/{memberId}',
    summary: "Change a person's roles",
    permission: 'users.manage',
    params: memberId,
    body: updateMemberSchema,
    response: done,
    handler: async ({ tx, tenantId, params, body }) => {
      await changeRoles(tx, tenantId, params.memberId, body.roles);
      return OK;
    },
  }),
  companyRoute(loadPermissions, {
    method: 'delete',
    path: '/companies/{companyId}/members/{memberId}',
    summary: 'Remove a person',
    whenUnpaid: true,
    permission: 'users.manage',
    params: memberId,
    response: done,
    handler: async ({ tx, tenantId, params }) => {
      await removeMember(tx, tenantId, params.memberId);
      return OK;
    },
  }),
  companyRoute(loadPermissions, {
    method: 'get',
    path: '/companies/{companyId}/invitations',
    summary: 'Invitations not yet accepted',
    permission: 'users.view',
    response: z.array(invitationSchema),
    handler: ({ tx, tenantId }) => listInvitations(tx, tenantId),
  }),
  companyRoute(loadPermissions, {
    method: 'post',
    path: '/companies/{companyId}/invitations',
    summary: 'Invite a person by email',
    permission: 'users.manage',
    body: createInvitationSchema,
    response: invitationSchema,
    status: 201,
    handler: async ({ tx, tenantId, actor, body }) => {
      await limitRate(`invite:${tenantId}`, 60, 3600);
      return invite(tx, tenantId, actor, body);
    },
  }),
  companyRoute(loadPermissions, {
    method: 'delete',
    path: '/companies/{companyId}/invitations/{invitationId}',
    summary: 'Cancel an invitation',
    whenUnpaid: true,
    permission: 'users.manage',
    params: invitationId,
    response: done,
    handler: async ({ tx, tenantId, params }) => {
      await cancelInvitation(tx, tenantId, params.invitationId);
      return OK;
    },
  }),
  companyRoute(loadPermissions, {
    method: 'get',
    path: '/companies/{companyId}/support-access',
    summary: 'When support could look at this company, and who did',
    permission: 'support.view',
    response: z.array(supportAccessSchema),
    handler: ({ tx, tenantId }) => listSupportAccess(tx, tenantId),
  }),
  companyRoute(loadPermissions, {
    method: 'post',
    path: '/companies/{companyId}/support-access',
    summary: 'Let support look, for a time. They can change nothing and take no files',
    permission: 'support.manage',
    whenUnpaid: true,
    body: allowSupportSchema,
    response: done,
    status: 201,
    handler: async ({ tx, tenantId, actor, body }) => {
      await allowSupport(tx, tenantId, actor, body);
      return OK;
    },
  }),
  companyRoute(loadPermissions, {
    method: 'delete',
    path: '/companies/{companyId}/support-access/{accessId}',
    summary: 'Take the permission back at once',
    permission: 'support.manage',
    whenUnpaid: true,
    params: accessId,
    response: done,
    handler: async ({ tx, tenantId, params }) => {
      await withdrawSupport(tx, tenantId, params.accessId);
      return OK;
    },
  }),
];
