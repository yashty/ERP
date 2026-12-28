import { describe, expect, it } from 'vitest';
import { ownerDb } from '../helpers.ts';

/** Tables not tied to one company, each with its own policy and reason. */
const NOT_TENANT_OWNED: Record<string, string> = {
  tenant: 'is the company itself; its policy uses id',
  app_user: 'a person can belong to several companies',
  user_credential: 'belongs to a person; only that person can reach it',
  user_second_step: 'belongs to a person; only that person can reach it',
  platform_staff: 'our own people; the app has no access',
  staff_action: 'what our people did; the app has no access',
  tax_rule_set: 'the GST rules, the same for every company; the app can only read them',
  payroll_rule_set: 'the rates for salaries, the same for every company; the app can only read them',
  plan: 'loaded by an operator, the same for every company',
  _prisma_migrations: 'migration history; the app has no access',
};
/** Business tables must be audited. These hold plumbing, or are logs themselves. */
const NOT_AUDITED = new Set([
  // Written with the recipe version, order or entry, which are audited.
  'recipe_line',
  // Written and removed with their pay run, which is audited, and fixed once it is approved.
  'payslip',
  'payslip_line',
  'production_order_line',
  'production_entry_line',
  'job_work_challan_line',
  'job_work_return_line',
  'job_work_use',
  'app_user',
  'user_credential',
  // Who signs in how. The person gets an email about each change.
  'user_second_step',
  // Our own people, added by an operator; and the log of what they did.
  'platform_staff',
  'staff_action',
  '_prisma_migrations',
  'audit_event',
  'outbox_event',
  'idempotency_key',
  'number_counter',
  'document_number',
  // A photo on its way to a bill, erased when the bill is saved. The bill is audited.
  'bill_photo',
  // The bytes of a file. Adding and removing it is audited on document_file.
  'document_file_content',
  // A working copy of an uploaded file, deleted when the import ends. The job itself is audited.
  'import_row',
  // Written once with their journal, which is audited, and never changed.
  'journal_line',
  'open_item',
  'settlement',
  // The finished file, deleted after a week. The job is audited.
  'export_file',
  // Messages from the payment provider, kept as they came. The subscription is audited.
  'billing_event',
  // Loaded by an operator, not by a company.
  'plan',
  // Lines of an uploaded file. The upload is audited.
  'bank_statement_line',
  // Written once with their document, which is audited, and never changed.
  'purchase_order_line',
  'purchase_requisition_line',
  'rfq_line',
  'supplier_quote_line',
  'goods_receipt_line',
  'supplier_bill_line',
  'purchase_return_line',
  'supplier_credit_line',
  'freight_charge_line',
  'self_invoice_line',
  'stock_transfer_line',
  'stock_adjustment_line',
  'sales_order_line',
  'agreement_line',
  'delivery_line',
  'sales_invoice_line',
  'sales_note_line',
  'tax_entry',
  // Lines of an uploaded file from the GST portal. The upload is audited.
  'gstr2b_line',
  // Loaded by an operator, not by a company.
  'tax_rule_set',
  'payroll_rule_set',
  // The sheet of a stock count. Its result, an adjustment, is audited.
  'stock_count_line',
  // The stock ledger is a log itself. The two totals follow it by trigger.
  'stock_movement',
  'stock_position',
  'item_cost',
  // The same for shelves.
  'shelf_movement',
  'shelf_position',
  // Who picked what is on the line itself. The pick list is audited.
  'pick_line',
  // Boxes are packed again as a whole. They change neither stock nor money.
  'package',
  'package_line',
  // A log of messages to customers, with who sent them.
  'payment_reminder',
  // Messages to one person, not business data.
  'notification',
]);

const names = async (sql: string) =>
  (await ownerDb.query<{ name: string }>(sql)).rows.map((row) => row.name).sort();

describe('database rules that every table must follow', () => {
  it('every table has row-level security, forced on its owner too', async () => {
    expect(
      await names(`SELECT relname AS name FROM pg_class
        WHERE relnamespace = 'public'::regnamespace AND relkind IN ('r', 'p')
          AND relname <> '_prisma_migrations'
          AND NOT (relrowsecurity AND relforcerowsecurity)`),
    ).toEqual([]);
  });

  it('every table has tenant_id, or is on the approved list', async () => {
    expect(
      await names(`SELECT c.relname AS name FROM pg_class c
        WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p') AND NOT c.relispartition
          AND NOT EXISTS (SELECT 1 FROM pg_attribute a
            WHERE a.attrelid = c.oid AND a.attname = 'tenant_id' AND a.attnotnull)`),
    ).toEqual(Object.keys(NOT_TENANT_OWNED).sort());
  });

  it('every tenant table has the standard isolation policy', async () => {
    expect(
      await names(`SELECT c.relname AS name FROM pg_class c
        JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'tenant_id'
        WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p') AND NOT c.relispartition
          AND NOT EXISTS (SELECT 1 FROM pg_policies p WHERE p.tablename = c.relname
            AND p.policyname = 'tenant_isolation' AND p.cmd = 'ALL'
            AND p.qual = '(tenant_id = app_tenant_id())' AND p.with_check = '(tenant_id = app_tenant_id())')`),
    ).toEqual([]);
  });

  it('foreign keys between tenant tables include tenant_id', async () => {
    expect(
      await names(`SELECT con.conrelid::regclass || '.' || con.conname AS name
        FROM pg_constraint con
        JOIN pg_attribute child ON child.attrelid = con.conrelid AND child.attname = 'tenant_id'
        JOIN pg_attribute parent ON parent.attrelid = con.confrelid AND parent.attname = 'tenant_id'
        WHERE con.contype = 'f'
          AND NOT (child.attnum = ANY (con.conkey) AND parent.attnum = ANY (con.confkey))`),
    ).toEqual([]);
  });

  it('every business table is audited', async () => {
    const missing = await names(`SELECT c.relname AS name FROM pg_class c
      WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p') AND NOT c.relispartition
        AND NOT EXISTS (SELECT 1 FROM pg_trigger t WHERE t.tgrelid = c.oid AND t.tgname = 'audit')`);
    expect(missing).toEqual([...NOT_AUDITED].sort());
  });

  it('no column uses floating point', async () => {
    expect(
      await names(`SELECT table_name || '.' || column_name AS name FROM information_schema.columns
        WHERE table_schema = 'public' AND data_type IN ('real', 'double precision', 'money')`),
    ).toEqual([]);
  });

  it('the app roles cannot bypass security, own tables, truncate, or rewrite history', async () => {
    const roles = await ownerDb.query(`SELECT rolname FROM pg_roles
      WHERE rolname IN ('erp_app', 'erp_dispatcher', 'erp_admin')
        AND (rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb)`);
    expect(roles.rows).toEqual([]);
    expect(
      await names(`SELECT relname AS name FROM pg_class
        WHERE relowner IN (SELECT oid FROM pg_roles WHERE rolname IN ('erp_app', 'erp_dispatcher', 'erp_admin'))`),
    ).toEqual([]);
    const grants = await names(`SELECT DISTINCT table_name || ' ' || privilege_type AS name
      FROM information_schema.role_table_grants
      WHERE grantee = 'erp_app' AND (privilege_type IN ('TRUNCATE', 'DELETE', 'TRIGGER', 'REFERENCES')
        OR table_name LIKE 'audit_event%' OR table_name = 'document_number')`);
    expect(grants).toEqual([
      'audit_event SELECT',
      'bank_match DELETE',
      // The bytes of a removed file. The removal is audited on document_file.
      'document_file_content DELETE',
      'document_number INSERT',
      'document_number SELECT',
      'export_file DELETE',
      'idempotency_key DELETE',
      'import_row DELETE',
      'item_pack DELETE',
      'membership_role DELETE',
      'notification DELETE',
      'outbox_event DELETE',
      'package DELETE',
      'package_line DELETE',
      'party_address DELETE',
      'payroll_extra DELETE',
      'payslip DELETE',
      'payslip_line DELETE',
      'pick_line DELETE',
      'price_list_line DELETE',
      'production_order_line DELETE',
      'reorder_rule DELETE',
      'salary_structure DELETE',
      'serial_event DELETE',
      'user_credential DELETE',
      'user_second_step DELETE',
      'warehouse_level DELETE',
    ]);
    expect(
      await names(`SELECT DISTINCT table_name AS name FROM information_schema.column_privileges
        WHERE grantee = 'erp_dispatcher'`),
    ).toEqual(['outbox_event', 'tenant']);
    // The staff console: no customer, item, document, ledger or person, and not what a job is about.
    expect(
      await names(`SELECT DISTINCT table_name || ' ' || privilege_type || CASE WHEN table_name IN ('tenant', 'membership', 'outbox_event')
          THEN ' ' || column_name ELSE '' END AS name
        FROM information_schema.column_privileges WHERE grantee = 'erp_admin'`),
    ).toMatchInlineSnapshot(`
      [
        "billing_event SELECT",
        "membership SELECT status",
        "membership SELECT tenant_id",
        "outbox_event SELECT completed_at",
        "outbox_event SELECT created_at",
        "outbox_event SELECT failed_at",
        "outbox_event SELECT id",
        "outbox_event SELECT published_at",
        "outbox_event SELECT tenant_id",
        "outbox_event SELECT type",
        "outbox_event UPDATE failed_at",
        "outbox_event UPDATE published_at",
        "payroll_rule_set INSERT",
        "payroll_rule_set SELECT",
        "plan SELECT",
        "platform_staff SELECT",
        "platform_staff UPDATE",
        "staff_action INSERT",
        "staff_action SELECT",
        "subscription SELECT",
        "subscription UPDATE",
        "support_access SELECT",
        "tax_rule_set INSERT",
        "tax_rule_set SELECT",
        "tenant SELECT created_at",
        "tenant SELECT id",
        "tenant SELECT name",
      ]
    `);
  });
});
