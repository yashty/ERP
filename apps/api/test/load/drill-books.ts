/** Used by infra/backup/drill.sh: `post <n> [new]` makes invoices, `show` describes the books in one line. */
process.env.LOG_LEVEL = 'fatal';
process.env.REDIS_URL = process.env.LOAD_REDIS_URL ?? 'redis://localhost:6379/6';
const { appDb, asTenant, Company, ownerDb, Person, Seller } = await import('../helpers.ts');
const { redis } = await import('../../src/kernel/redis.ts');
const { disconnectDatabase, withTenant } = await import('../../src/kernel/db.ts');
const { recordsThatDiffer } = await import('../../src/modules/accounting/reports.ts');
const [, , command, times, fresh] = process.argv;

const saved = fresh ? null : await redis.get('drill');
if (command === 'post') {
  let company: InstanceType<typeof Company>;
  if (saved) {
    const { id, userId, email } = JSON.parse(saved) as { id: string; userId: string; email: string };
    company = new Company(id, await Person.returning(userId, email));
  } else {
    company = await Company.create();
    // A second one, to see that they are still kept apart.
    await (await Company.create()).party('Of another company');
    await redis.set('drill', JSON.stringify({ id: company.id, userId: company.owner.userId, email: company.owner.email }), 'EX', 3600);
  }
  const seller = await Seller.of(company, 'unregistered');
  const party = await company.party(`Customer ${Date.now()}`);
  const item = await seller.goods(`Tea ${Date.now()}`, '1000', '10', {}, null);
  for (let n = 0; n < Number(times); n++) await seller.invoice(party, [{ itemId: item.itemId, unitId: item.unitId, quantity: '2', price: '15' }]);
} else if (saved) {
  const { id, userId } = JSON.parse(saved) as { id: string; userId: string };
  const actor = { userId };
  const differ = await withTenant(id, actor, (tx) => recordsThatDiffer({ tx, tenantId: id, actor, permissions: new Set() }));
  if (differ !== 0) throw new Error(`The books do not agree: ${differ}`);
  const [row] = await asTenant<{ text: string }>(id, userId, `SELECT
    (SELECT count(*) FROM sales_invoice) || ' invoices, ' || (SELECT count(*) FROM journal_line) || ' ledger lines, debit ' ||
    (SELECT sum(debit) FROM journal_line) || ', credit ' || (SELECT sum(credit) FROM journal_line) || ', ' ||
    (SELECT count(*) FROM party) || ' customers, ' || (SELECT count(*) FROM audit_event) || ' audit lines, last number ' ||
    (SELECT max(formatted) FROM document_number WHERE document_type = 'sales_invoice') AS text`);
  if ((await asTenant(null, null, 'SELECT 1 FROM party')).length !== 0) throw new Error('Rows are visible without a company');
  console.log(row?.text);
}
await Promise.allSettled([appDb.end(), ownerDb.end(), redis.quit(), disconnectDatabase()]);
export {};
