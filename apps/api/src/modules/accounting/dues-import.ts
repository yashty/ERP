import { type OpeningBill, positiveMoneySchema } from '@erp/shared';
import { readAmount, readDate, registerImport } from '../masters/index.ts';
import { openingStatus, postOpening } from './journals.ts';

const key = (text: string) => text.trim().toLowerCase();

for (const kind of ['customer_dues', 'supplier_dues'] as const) {
  const side = kind === 'customer_dues' ? 'receivable' : 'payable';
  registerImport(kind, {
    manage: 'accounts.manage',
    reader: async (tx, tenantId, permissions, sources) => {
      const names = sources.map(({ values }) => key(values.partyName ?? ''));
      const parties = await tx.$queryRaw<{ id: string; name: string }[]>`
        SELECT id, lower(name) AS name FROM party WHERE tenant_id = ${tenantId}::uuid AND lower(name) = ANY (${names})
          AND CASE WHEN ${side} = 'receivable' THEN is_customer ELSE is_supplier END`;
      const ids = new Map(parties.map((party) => [party.name, party.id]));
      const old = await tx.openItem.findMany({
        where: { tenantId, side, partyId: { in: parties.map((party) => party.id) } },
        select: { partyId: true, reference: true },
      });
      // The same file sent twice must not double the dues.
      const used = new Set(old.map((item) => `${item.partyId}|${key(item.reference ?? '')}`));
      const { booksFrom } = await openingStatus({ tx, tenantId, permissions, actor: { userId: '' } });
      return (row) => {
        const partyId = row.read('partyName', (text) => ids.get(key(text)), '', 'unknown');
        const reference = row.text('billNumber');
        const date = row.read('billDate', readDate, '');
        const dueDate = row.read('dueDate', readDate, date);
        const amount = row.read('dueAmount', (text) => positiveMoneySchema.safeParse(readAmount(text)).data, '');
        if (date >= booksFrom) row.add('billDate', 'invalid');
        if (dueDate < date) row.add('dueDate', 'invalid');
        if (reference.length > 50) row.add('billNumber', 'invalid');
        const bill = `${partyId}|${key(reference)}`;
        if (partyId && reference && used.has(bill)) row.add('billNumber', 'duplicate');
        used.add(bill);
        const input: OpeningBill = { partyId, side, reference, date, dueDate, amount };
        return { existing: null, write: { kind: 'other', input, existing: null } };
      };
    },
    write: async (tx, tenantId, actor, permissions, inputs) => {
      await postOpening({ tx, tenantId, actor, permissions }, { gstRegistrationId: null, lines: [], bills: inputs as OpeningBill[] });
    },
  });
}
