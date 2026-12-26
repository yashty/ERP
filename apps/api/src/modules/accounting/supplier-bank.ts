import type { SupplierBank, supplierBankInputSchema } from '@erp/shared';
import type { z } from 'zod';
import { defineCommand, submit } from '../../kernel/approvals.ts';
import { decryptField, encryptField } from '../../kernel/crypto.ts';
import { notFound } from '../../kernel/errors.ts';
import type { Ctx } from '../../kernel/context.ts';

/** Where a supplier is paid. Changing it is a common fraud, so a second person confirms each change. */
export const accountNumberOf = (tenantId: string, encrypted: string) => decryptField(encrypted, tenantId);

interface Change {
  partyId: string;
  holderName: string;
  ifsc: string;
  last4: string;
  /** Encrypted before it is stored anywhere, also while it waits for approval. */
  accountNumberEncrypted: string;
}

const command = defineCommand<Change>({
  type: 'supplier_bank',
  postPermission: () => 'supplier_bank.manage',
  approvePermission: () => 'supplier_bank.approve',
  triggers: () => Promise.resolve([{ trigger: 'supplier_bank' as const, amount: null }]),
  summary: async (input, ctx) => ({
    name: (await supplier(ctx, input.partyId)).name,
    text: `${input.holderName}, ${input.ifsc}, ••${input.last4}`,
  }),
  post: async (input, { tx, tenantId, actor }) => {
    await tx.partyBank.updateMany({
      where: { tenantId, partyId: input.partyId, isActive: true },
      data: { isActive: false },
    });
    const { id } = await tx.partyBank.create({ data: { ...input, tenantId, createdBy: actor.userId } });
    return { id, number: null };
  },
});

async function supplier({ tx, tenantId }: Ctx, id: string) {
  const party = await tx.party.findFirst({ where: { tenantId, id, isSupplier: true } });
  if (!party) throw notFound();
  return party;
}

export async function getSupplierBank(ctx: Ctx, partyId: string): Promise<SupplierBank> {
  await supplier(ctx, partyId);
  const { tx, tenantId, permissions } = ctx;
  const bank = await tx.partyBank.findFirst({ where: { tenantId, partyId, isActive: true } });
  if (!bank) return null;
  const pays = permissions.has('payments.post') || permissions.has('payments.approve');
  return {
    holderName: bank.holderName,
    ifsc: bank.ifsc,
    last4: bank.last4,
    accountNumber: pays ? accountNumberOf(tenantId, bank.accountNumberEncrypted) : null,
  };
}

export async function changeSupplierBank(ctx: Ctx, partyId: string, input: z.output<typeof supplierBankInputSchema>) {
  await supplier(ctx, partyId);
  return submit(
    command,
    {
      partyId,
      holderName: input.holderName,
      ifsc: input.ifsc,
      last4: input.accountNumber.slice(-4),
      accountNumberEncrypted: encryptField(input.accountNumber, ctx.tenantId),
    },
    ctx,
  );
}
