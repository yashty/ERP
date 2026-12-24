import { type AUDITED_TABLES, type AuditEvent, type RoleCode } from '@erp/shared';
import type { Tx } from '../../kernel/db.ts';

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

  const data = (row: (typeof page)[number]) => (row.after ?? row.before) as Record<string, string>;
  const idsOf = (column: string) =>
    page.filter((row) => row.tableName === 'membership_role').map((row) => data(row)[column] ?? '');
  const membershipIds = [
    ...idsOf('membership_id'),
    ...page.filter((row) => row.tableName === 'membership').map((row) => data(row).id ?? ''),
  ];
  const [memberships, roles] = await Promise.all([
    tx.membership.findMany({
      where: { tenantId, id: { in: membershipIds } },
      include: { user: true },
    }),
    tx.role.findMany({ where: { tenantId, id: { in: idsOf('role_id') } } }),
  ]);
  const people = new Map(memberships.map((m) => [m.id, m.user.name]));
  const roleCodes = new Map(roles.map((r) => [r.id, r.code as RoleCode]));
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
      case 'number_series':
        return { name: value.prefix ?? null, role: null };
      case 'tenant':
        return { name: value.name ?? null, role: null };
    }
  };
  return {
    items: page.map((row) => ({
      seq: String(row.seq),
      occurredAt: row.occurredAt.toISOString(),
      actorName: names.get(row.actorId) ?? row.actorId,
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
