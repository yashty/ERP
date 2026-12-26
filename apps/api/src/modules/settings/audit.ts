import { type AUDITED_TABLES, type AuditEvent, type RoleCode } from '@erp/shared';
import type { Tx } from '../../kernel/db.ts';

/** Changes made by a software update, not by a person. */
const SYSTEM = '00000000-0000-0000-0000-000000000000';

type Table = (typeof AUDITED_TABLES)[number];

export async function listAuditEvents(
  tx: Tx,
  tenantId: string,
  query: { table?: Table | undefined; before?: string | undefined; limit: number },
) {
  const rows = await tx.auditEvent.findMany({
    where: {
      tenantId,
      ...(query.table ? { tableName: query.table } : {}),
      ...(query.before ? { seq: { lt: BigInt(query.before) } } : {}),
    },
    orderBy: { seq: 'desc' },
    take: query.limit + 1,
  });
  const page = rows.slice(0, query.limit);
  const actors = await tx.appUser.findMany({
    where: { id: { in: [...new Set(page.map((row) => row.actorId))] } },
  });
  const names = new Map(actors.map((actor) => [actor.id, actor.name]));
  // Someone who is not a user of ours is one of our staff.
  for (const id of new Set(page.map((row) => row.actorId))) {
    if (id === SYSTEM || names.has(id)) continue;
    const [staff] = await tx.$queryRaw<{ name: string | null }[]>`SELECT staff_name(${id}::uuid) AS name`;
    if (staff?.name) names.set(id, `${staff.name} (ERP)`);
  }

  const data = (row: (typeof page)[number]) => (row.after ?? row.before) as Record<string, string>;
  const idsOf = (column: string) =>
    page.filter((row) => row.tableName === 'membership_role').map((row) => data(row)[column] ?? '');
  const membershipIds = [
    ...idsOf('membership_id'),
    ...page.filter((row) => row.tableName === 'membership').map((row) => data(row).id ?? ''),
  ];
  const memberships = await tx.membership.findMany({
    where: { tenantId, id: { in: membershipIds } },
    include: { user: true },
  });
  const roles = await tx.role.findMany({ where: { tenantId, id: { in: idsOf('role_id') } } });
  const people = new Map(memberships.map((m) => [m.id, m.user.name]));
  const roleCodes = new Map(roles.map((r) => [r.id, r.code as RoleCode]));
  const idsIn = (column: string) => page.map((row) => data(row)[column]).filter((id) => id !== undefined && id !== null);
  const named = new Map<string, string>();
  for (const { id, name } of await tx.item.findMany({ where: { tenantId, id: { in: idsIn('item_id') } } })) {
    named.set(id, name);
  }
  for (const { id, name } of await tx.party.findMany({ where: { tenantId, id: { in: idsIn('party_id') } } })) {
    named.set(id, name);
  }
  for (const { id, name } of await tx.employee.findMany({ where: { tenantId, id: { in: idsIn('employee_id') } } })) named.set(id, name);
  const subjectOf = (row: (typeof page)[number]): AuditEvent['subject'] => {
    const value = data(row);
    switch (row.tableName as Table) {
      case 'membership':
        return { name: people.get(value.id ?? '') ?? null, role: null };
      case 'membership_role':
        return {
          name: people.get(value.membership_id ?? '') ?? null,
          role: roleCodes.get(value.role_id ?? '') ?? null,
        };
      case 'role':
        return { name: null, role: value.code as RoleCode };
      case 'invitation':
        return { name: value.email ?? null, role: null };
      case 'gst_registration':
        return { name: value.gstin ?? null, role: null };
      case 'number_series':
        return { name: value.prefix ?? null, role: null };
      case 'item_pack':
      case 'price_list_line':
        return { name: named.get(value.item_id ?? '') ?? null, role: null };
      case 'item_tax_rate':
      case 'reorder_rule':
      case 'warehouse_level':
      case 'production_order':
        return { name: named.get(value.item_id ?? '') ?? null, role: null };
      case 'salary_structure':
      case 'attendance':
      case 'leave_entry':
      case 'staff_advance':
      case 'payroll_extra':
        return { name: named.get(value.employee_id ?? '') ?? null, role: null };
      case 'pay_run':
        return { name: named.get(value.employee_id ?? '') ?? value.month ?? null, role: null };
      case 'staff_payment':
        return { name: null, role: null };
      case 'batch':
        return { name: [named.get(value.item_id ?? ''), value.batch_number].filter(Boolean).join(' '), role: null };
      case 'sales_order':
      case 'delivery':
      case 'sales_invoice':
      case 'sales_note':
      case 'input_document':
      case 'rfq_supplier':
      case 'supplier_quote':
      case 'purchase_order':
      case 'goods_receipt':
      case 'supplier_bill':
      case 'purchase_return':
      case 'supplier_credit':
      case 'freight_charge':
      case 'self_invoice':
      case 'order_link':
      case 'party_bank':
      case 'money_voucher':
      case 'post_dated_cheque':
      case 'party_address':
      case 'job_work_challan':
      case 'job_work_return':
        return { name: named.get(value.party_id ?? '') ?? null, role: null };
      case 'shelf':
        return { name: value.code ?? null, role: null };
      case 'accounting_period':
        return { name: value.starts_on ?? null, role: null };
      case 'gst_setoff':
        return { name: value.month ?? null, role: null };
      case 'e_document':
        return { name: value.document_number ?? null, role: null };
      case 'tax_payment':
        return { name: value.reference ?? null, role: null };
      case 'bank_statement':
      case 'import_job':
        return { name: value.file_name ?? null, role: null };
      case 'inventory_setting':
      case 'sales_setting':
      case 'subscription':
      case 'support_access':
      case 'share_link':
      case 'stock_transfer':
      case 'stock_count':
      case 'pick_list':
      case 'production_setting':
      case 'recipe_version':
      case 'production_entry':
      case 'stock_adjustment':
      case 'company_profile':
      case 'purchase_requisition':
      case 'rfq':
        return { name: null, role: null };
      case 'support_visit':
        return { name: value.staff_name ?? null, role: null };
      default:
        return { name: value.name ?? null, role: null };
    }
  };
  return {
    items: page.map((row) => ({
      seq: String(row.seq),
      occurredAt: row.occurredAt.toISOString(),
      actorName: names.get(row.actorId) ?? (row.actorId === SYSTEM ? null : row.actorId),
      requestId: row.requestId,
      table: row.tableName as Table,
      subject: subjectOf(row),
      action: row.action as AuditEvent['action'],
      before: row.before as Record<string, unknown> | null,
      after: row.after as Record<string, unknown> | null,
    })),
    nextBefore: rows.length > query.limit ? String(page.at(-1)?.seq) : null,
  };
}
