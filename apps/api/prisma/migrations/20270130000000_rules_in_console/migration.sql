-- Staff can add tax and payroll rules in the console. See docs/adr/0043-rules-in-the-console.md.
-- They can add and read, never change or remove: documents point to their rules by code.
CREATE POLICY added_in_console ON tax_rule_set FOR INSERT TO erp_admin WITH CHECK (true);
CREATE POLICY added_in_console ON payroll_rule_set FOR INSERT TO erp_admin WITH CHECK (true);
GRANT SELECT, INSERT ON tax_rule_set, payroll_rule_set TO erp_admin;
