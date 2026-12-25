import {
  DEFAULT_PREFIXES,
  DOCUMENT_TYPES,
  LATER_TYPES,
  type Permission,
  ROLE_CODES,
  ROLE_PERMISSIONS,
} from '@erp/shared';
import { v5 as uuidv5, v7 as uuidv7 } from 'uuid';
import { runCompanyHooks } from '../../kernel/company-hooks.ts';
import { type Actor, type Tx, withTenant } from '../../kernel/db.ts';
import { entitlement } from '../../kernel/entitlements.ts';
import { AppError, notFound } from '../../kernel/errors.ts';
import { hashRequest, once } from '../../kernel/idempotency.ts';
import { partsOf } from '../../kernel/parts.ts';

const COMPANY_NAMESPACE = 'b0a3b5a6-6a57-4b53-9d6e-7d6f0f2f3c11';

/**
 * Creates a company with its roles, the caller as owner, and one number series per document
 * type. The id is derived from the caller and the idempotency key, so a repeated request
 * lands on the same company and returns it instead of making a second one.
 */
export async function createCompany(
  actor: Actor,
  name: string,
  idempotencyKey: string,
): Promise<{ id: string; name: string }> {
  const id = uuidv5(`${actor.userId}:${idempotencyKey}`, COMPANY_NAMESPACE);
  const result = await withTenant(id, actor, (tx) =>
    once(tx, { tenantId: id, key: idempotencyKey, hash: hashRequest(['company', name]) }, async () => {
      await tx.tenant.create({ data: { id, name, createdBy: actor.userId } });
      const roles = ROLE_CODES.map((code) => ({
        id: uuidv7(),
        tenantId: id,
        code,
        permissions: [...ROLE_PERMISSIONS[code]],
      }));
      await tx.role.createMany({ data: roles });
      const membership = await tx.membership.create({
        data: { tenantId: id, userId: actor.userId, createdBy: actor.userId },
      });
      const owner = roles.find((role) => role.code === 'owner');
      if (!owner) throw new Error('Owner role missing');
      await tx.membershipRole.create({
        data: { tenantId: id, membershipId: membership.id, roleId: owner.id },
      });
      await tx.numberSeries.createMany({
        data: DOCUMENT_TYPES.filter((type) => !LATER_TYPES.includes(type)).map((documentType) => ({
          tenantId: id,
          documentType,
          prefix: DEFAULT_PREFIXES[documentType],
          padWidth: 5,
          isDefault: true,
          createdBy: actor.userId,
        })),
      });
      await runCompanyHooks(tx, id, actor);
      return { status: 201, body: { id, name } };
    }),
  );
  return result.body;
}

export async function getCompany(tx: Tx, tenantId: string, permissions: ReadonlySet<Permission>) {
  const tenant = await tx.tenant.findUnique({ where: { id: tenantId } });
  if (!tenant) throw notFound();
  const { state, until, features } = await entitlement(tx, tenantId);
  return {
    id: tenant.id,
    name: tenant.name,
    rowVersion: tenant.rowVersion,
    permissions: [...permissions],
    account: { state, until: until?.toISOString() ?? null, features },
    parts: await partsOf(tx, tenantId),
  };
}

export async function renameCompany(
  tx: Tx,
  tenantId: string,
  change: { name: string; rowVersion: number },
): Promise<void> {
  const { count } = await tx.tenant.updateMany({
    where: { id: tenantId, rowVersion: change.rowVersion },
    data: { name: change.name, rowVersion: { increment: 1 } },
  });
  if (count === 0) throw new AppError('stale_version', 'Someone else changed this. Reload first.');
}
