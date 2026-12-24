import {
  acceptInvitationSchema,
  companySchema,
  companySummarySchema,
  createCompanySchema,
  createInvitationSchema,
  forgotPasswordSchema,
  invitationSchema,
  type Locale,
  memberSchema,
  returnPathSchema,
  sessionSchema,
  setPasswordSchema,
  signInSchema,
  signUpSchema,
  updateCompanySchema,
  updateMemberSchema,
  updateProfileSchema,
} from '@erp/shared';
import { z } from 'zod';
import { withUser } from '../../kernel/db.ts';
import { companyRoute, publicRoute, type RouteInfo, userRoute } from '../../kernel/http.ts';
import { limitRate } from '../../kernel/rate-limit.ts';
import { forgotPassword, setPassword, signIn, signOut, signUp } from './accounts.ts';
import { createCompany, getCompany, renameCompany } from './companies.ts';
import { acceptInvitation, cancelInvitation, invite, listInvitations } from './invitations.ts';
import { changeRoles, listMembers, loadPermissions, removeMember } from './members.ts';

const done = z.object({ ok: z.literal(true) });
const OK = { ok: true } as const;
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
    response: z.object({ returnTo: returnPathSchema }),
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
  userRoute({
    method: 'post',
    path: '/auth/sign-out',
    summary: 'Sign out of this browser',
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
    response: sessionSchema,
    handler: ({ actor, session }) =>
      withUser(actor, async (tx) => {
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
        };
      }),
  }),
  userRoute({
    method: 'put',
    path: '/profile',
    summary: 'Change language',
    body: updateProfileSchema,
    response: done,
    handler: ({ actor, body }) =>
      withUser(actor, async (tx) => {
        await tx.appUser.update({ where: { id: actor.userId }, data: { locale: body.locale } });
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
];
