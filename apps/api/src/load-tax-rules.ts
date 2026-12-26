import { taxRulesSchema } from '@erp/shared';
import { loadRules } from './load-rules.ts';

/** GST rules: npm run tax:load -- rules.json */
await loadRules('tax:load', 'tax_rule_set', taxRulesSchema);
