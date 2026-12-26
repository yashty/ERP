import {
  type CalendarDate,
  type CompanyDetails,
  decimal,
  type ItemRateRow,
  type setItemRatesSchema,
  type TaxRate,
  type TaxRules,
  taxRulesSchema,
  type TaxStatus,
  type TaxTreatment,
  todayInIndia,
} from '@erp/shared';
import type { z } from 'zod';
import { config } from '../../kernel/config.ts';
import { type Ctx, invalid, toDate } from '../../kernel/context.ts';
import { likeText, PAGE, pageOf } from '../../kernel/documents.ts';
import { AppError } from '../../kernel/errors.ts';
import { getCompanyDetails } from '../masters/index.ts';

/** The confirmed rules for a date, or nothing. No rule is ever filled in by the program. */
export async function rulesOn({ tx }: Pick<Ctx, 'tx'>, date: CalendarDate): Promise<TaxRules | null> {
  const row = await tx.taxRuleSet.findFirst({ where: { effectiveFrom: { lte: toDate(date) } }, orderBy: { effectiveFrom: 'desc' } });
  return row ? taxRulesSchema.parse(row.rules) : null;
}

/** The rules a stored document was made with. */
export async function rulesByCode({ tx }: Pick<Ctx, 'tx'>, code: string | null): Promise<TaxRules | null> {
  const row = code ? await tx.taxRuleSet.findUnique({ where: { code } }) : null;
  return row ? taxRulesSchema.parse(row.rules) : null;
}

/** How this company sells: with GST under confirmed rules, or without GST. Anything else is refused. */
export async function sellerOn(
  ctx: Pick<Ctx, 'tx' | 'tenantId'>,
  date: CalendarDate,
  /** The GSTIN it sells with. Empty: the main one. */
  gstRegistrationId: string | null = null,
): Promise<{ company: CompanyDetails; rules: TaxRules | null }> {
  const company = await getCompanyDetails(ctx.tx, ctx.tenantId, gstRegistrationId);
  switch (company.gstScheme) {
    case null:
      throw new AppError('company_incomplete', 'Choose the GST type of the company first');
    case 'unregistered':
      return { company, rules: null };
    case 'composition':
      throw new AppError('scheme_not_supported', 'Composition dealers are not supported yet');
    case 'regular': {
      if (!company.stateCode) throw new AppError('company_incomplete', 'Fill in the state of the company first');
      const rules = await rulesOn(ctx, date);
      if (!rules) throw new AppError('gst_rules_missing', 'No confirmed GST rules are loaded');
      return { company, rules };
    }
  }
}

/** The rate of each item on a date, as far as it has one. */
export async function ratesOf({ tx, tenantId }: Pick<Ctx, 'tx' | 'tenantId'>, itemIds: readonly string[], date: CalendarDate): Promise<Map<string, TaxRate>> {
  const rows = await tx.itemTaxRate.findMany({
    where: { tenantId, itemId: { in: [...itemIds] }, effectiveFrom: { lte: toDate(date) } },
    orderBy: { effectiveFrom: 'asc' },
  });
  // Later rows replace earlier ones.
  return new Map(
    rows.map((row) => [
      row.itemId,
      { treatment: row.treatment as TaxTreatment, gstRate: row.gstRate.toFixed(), cessRate: row.cessRate.toFixed() },
    ]),
  );
}

/** The rate of each item on a date. All missing ones are named at once. */
export async function ratesOn(
  ctx: Pick<Ctx, 'tx' | 'tenantId'>,
  rules: TaxRules,
  items: readonly { id: string; name: string }[],
  date: CalendarDate,
): Promise<Map<string, TaxRate>> {
  const rates = await ratesOf(ctx, items.map((item) => item.id), date);
  const missing = items.filter((item) => {
    const rate = rates.get(item.id);
    // A rate that these rules no longer know is as good as none.
    return !rate || (rate.treatment === 'taxable' && !rules.rates.some((known) => decimal(known).equals(rate.gstRate)));
  });
  if (missing.length > 0) {
    throw new AppError(
      'gst_rate_missing',
      'Some items have no GST rate',
      [...new Set(missing.map((item) => item.name))].slice(0, 10).map((name) => ({ path: name, message: '' })),
    );
  }
  return rates;
}

const missingRates = ({ tx, tenantId }: Ctx) => tx.$queryRaw<{ count: number }[]>`
  SELECT count(*)::int AS count FROM item i WHERE i.tenant_id = ${tenantId}::uuid AND i.is_active
    AND NOT EXISTS (SELECT 1 FROM item_tax_rate r WHERE r.tenant_id = i.tenant_id AND r.item_id = i.id)`;

export async function taxStatus(ctx: Ctx): Promise<TaxStatus> {
  const rules = await rulesOn(ctx, todayInIndia());
  const company = await getCompanyDetails(ctx.tx, ctx.tenantId);
  const [row] = await missingRates(ctx);
  return {
    ruleSet: rules && { code: rules.code, fictional: rules.fictional, confirmedBy: rules.confirmedBy, confirmedOn: rules.confirmedOn },
    rates: rules?.rates ?? [],
    scheme: company.gstScheme,
    itemsWithoutRate: row?.count ?? 0,
    eDocuments: config.E_DOCUMENT_PROVIDER,
  };
}

export async function listItemRates(
  { tx, tenantId }: Ctx,
  query: { q: string; show: 'missing' | 'all'; after?: string | undefined },
): Promise<{ items: ItemRateRow[]; nextAfter: string | null }> {
  const { q, show, after } = query;
  const today = todayInIndia();
  const rows = await tx.$queryRaw<ItemRateRow[]>`
    SELECT i.id AS "itemId", i.name, i.hsn_code AS "hsnCode", now_.rate, next_.rate AS next
    FROM item i
    LEFT JOIN LATERAL (SELECT jsonb_build_object('treatment', treatment, 'gstRate', trim_scale(gst_rate)::text,
        'cessRate', trim_scale(cess_rate)::text, 'from', effective_from::text) AS rate FROM item_tax_rate r
      WHERE r.tenant_id = i.tenant_id AND r.item_id = i.id AND r.effective_from <= ${today}::date
      ORDER BY r.effective_from DESC LIMIT 1) now_ ON true
    LEFT JOIN LATERAL (SELECT jsonb_build_object('treatment', treatment, 'gstRate', trim_scale(gst_rate)::text,
        'cessRate', trim_scale(cess_rate)::text, 'from', effective_from::text) AS rate FROM item_tax_rate r
      WHERE r.tenant_id = i.tenant_id AND r.item_id = i.id AND r.effective_from > ${today}::date
      ORDER BY r.effective_from LIMIT 1) next_ ON true
    WHERE i.tenant_id = ${tenantId}::uuid AND i.is_active
      AND (${q} = '' OR i.name ILIKE ${likeText(q)} OR i.sku ILIKE ${likeText(q)} OR i.hsn_code LIKE ${`${q.replaceAll(/\D/g, '') || 'x'}%`})
      AND (${show} = 'all' OR now_.rate IS NULL)
    ORDER BY i.name, i.id LIMIT ${PAGE + 1} OFFSET ${Number(after ?? 0)}`;
  return pageOf(rows, after);
}

/** Gives items a rate from a date. A document already posted keeps the rate it was made with. */
export async function setItemRates(ctx: Ctx, input: z.output<typeof setItemRatesSchema>): Promise<void> {
  const { tx, tenantId, actor } = ctx;
  const { itemIds, from, treatment, gstRate, cessRate } = input;
  const rules = await rulesOn(ctx, from);
  if (!rules) throw new AppError('gst_rules_missing', 'No confirmed GST rules are loaded');
  if (treatment === 'taxable' && !rules.rates.some((known) => decimal(known).equals(gstRate))) {
    throw invalid('gstRate', 'Not a rate of the loaded rules');
  }
  if ((await tx.item.count({ where: { tenantId, id: { in: itemIds } } })) !== new Set(itemIds).size) {
    throw invalid('itemIds', 'Choose items');
  }
  const same = { tenantId, itemId: { in: itemIds }, effectiveFrom: toDate(from) };
  const there = new Set((await tx.itemTaxRate.findMany({ where: same })).map((row) => row.itemId));
  await tx.itemTaxRate.updateMany({ where: same, data: { treatment, gstRate, cessRate } });
  await tx.itemTaxRate.createMany({
    data: [...new Set(itemIds)]
      .filter((itemId) => !there.has(itemId))
      .map((itemId) => ({ tenantId, itemId, effectiveFrom: toDate(from), treatment, gstRate, cessRate, createdBy: actor.userId })),
  });
}

