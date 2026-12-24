import { type Actor, withTenant, withUser } from '../../kernel/db.ts';
import { AppError } from '../../kernel/errors.ts';
import { logger } from '../../kernel/logger.ts';
import { revokeSessions } from '../../kernel/session.ts';
import { removeMember } from './members.ts';
import { checkSecondStep, confirmPassword } from './second-step.ts';

/**
 * Deletes what is only about the person: email, password, second step and access. The name stays,
 * because each company's log must keep saying who did what. See docs/privacy.md.
 */
export async function deleteAccount(actor: Actor, { password, code }: { password: string; code?: string | undefined }): Promise<void> {
  const { userId } = actor;
  await withUser(actor, (tx) => confirmPassword(tx, actor, password));
  await checkSecondStep(userId, code);
  const memberships = await withUser(actor, (tx) => tx.membership.findMany({ where: { userId, status: 'active' } }));
  // First only look, so that nobody is left half deleted.
  for (const { tenantId } of memberships) {
    const alone = await withTenant(tenantId, actor, async (tx) => {
      const owners = await tx.membership.findMany({
        where: { tenantId, status: 'active', roles: { some: { role: { code: 'owner' } } } },
      });
      return owners.length === 1 && owners[0]?.userId === userId;
    });
    if (alone) throw new AppError('last_owner', 'A company would be left without an owner');
  }
  for (const { tenantId, id } of memberships) await withTenant(tenantId, actor, (tx) => removeMember(tx, tenantId, id));
  await withUser(actor, async (tx) => {
    await tx.userSecondStep.deleteMany({ where: { userId } });
    await tx.userCredential.deleteMany({ where: { userId } });
    await tx.appUser.update({ where: { id: userId }, data: { email: `deleted-${userId}@deleted.invalid`, deletedAt: new Date() } });
  });
  await revokeSessions(userId);
  logger.info({ userId }, 'account deleted');
}
