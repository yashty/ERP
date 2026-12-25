import { payrollRulesSchema } from '@erp/shared';
import { loadRules } from './load-rules.ts';

/** Rates for salaries: npm run payroll:load -- rules.json */
await loadRules('payroll:load', 'payroll_rule_set', payrollRulesSchema);
