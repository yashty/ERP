import { createHmac, timingSafeEqual } from 'node:crypto';
import { type QuotePage, type SupplierLink, type SupplierReply, todayInIndia } from '@erp/shared';
import { v7 as uuidv7, validate as isUuid } from 'uuid';
import { config } from '../../kernel/config.ts';
import { addDays, type Ctx, fromDate, invalid } from '../../kernel/context.ts';
import { type Tx, withTenant } from '../../kernel/db.ts';
import { lockDocument, plain } from '../../kernel/documents.ts';
import { assertPaid } from '../../kernel/entitlements.ts';
import { AppError, notFound } from '../../kernel/errors.ts';
import { membersWith, notify } from '../../kernel/notifications.ts';
import { limitRate } from '../../kernel/rate-limit.ts';
import { orderOfRfq } from './quotes.ts';
import { contentOf } from './rfq-content.ts';
import { writeQuote } from './quote-entry.ts';

/**
 * A supplier's own page for one request: what is asked, and their answer. Nothing of other
 * suppliers, and no price of ours.
 */

/** A request without a reply-by date stops taking answers after this. */
const OPEN_DAYS = 30;
/** So that a forwarded link cannot fill the database with answers. */
const MOST_ANSWERS = 20;

function quoteToken(tenantId: string, linkId: string): string {
  const signature = createHmac('sha256', config.APP_SECRET).update(`quote:${tenantId}:${linkId}`).digest('base64url');
  return `${tenantId}.${linkId}.${signature}`;
}
/** After the #, so that no server along the way writes the secret into its logs. */
export const quoteUrl = (tenantId: string, linkId: string) => `${config.WEB_ORIGIN}/quote#${quoteToken(tenantId, linkId)}`;

/** The last day an answer is taken. */
export const closesOn = (rfq: { rfqDate: Date; replyBy: Date | null }) =>
  rfq.replyBy ? fromDate(rfq.replyBy) : addDays(fromDate(rfq.rfqDate), OPEN_DAYS);

async function supplierOf(ctx: Ctx, rfqId: string, partyId: string) {
  await lockDocument(ctx, 'rfq', rfqId);
  const row = await ctx.tx.rfqSupplier.findFirst({ where: { tenantId: ctx.tenantId, rfqId, partyId } });
  if (!row) throw notFound();
  return row;
}

/** The link of one supplier for one request, made the first time it is wanted. */
export async function linkFor(ctx: Ctx, rfqId: string, partyId: string): Promise<SupplierLink> {
  const { tx, tenantId } = ctx;
  const row = await supplierOf(ctx, rfqId, partyId);
  if (await orderOfRfq(ctx, rfqId)) throw new AppError('has_later_documents', 'An order was made from this');
  if (row.linkId) return { url: quoteUrl(tenantId, row.linkId) };
  const linkId = uuidv7();
  await tx.rfqSupplier.update({ where: { tenantId_id: { tenantId, id: row.id } }, data: { linkId } });
  return { url: quoteUrl(tenantId, linkId) };
}

export async function switchLinkOff(ctx: Ctx, rfqId: string, partyId: string): Promise<SupplierLink> {
  const row = await supplierOf(ctx, rfqId, partyId);
  await ctx.tx.rfqSupplier.update({ where: { tenantId_id: { tenantId: ctx.tenantId, id: row.id } }, data: { linkId: null } });
  return { url: null };
}

/** Nobody is signed in: the link stands for one supplier of one request, and `work` gets no permissions. */
const NOBODY = '00000000-0000-0000-0000-000000000000';
async function byLink<T>(token: string, work: (ctx: Ctx, at: { rfqId: string; partyId: string }) => Promise<T>): Promise<T> {
  const [tenantId = '', linkId = ''] = token.split('.');
  const expected = Buffer.from(quoteToken(tenantId, linkId));
  const given = Buffer.from(token);
  // One answer for a wrong, switched off and finished link: a stranger learns nothing.
  const invalidLink = () => new AppError('link_invalid', 'This link is no longer valid');
  if (!isUuid(tenantId) || !isUuid(linkId) || expected.length !== given.length || !timingSafeEqual(expected, given)) throw invalidLink();
  await limitRate(`quote:${linkId}`, 60, 60);
  const actor = { userId: NOBODY };
  return withTenant(tenantId, actor, async (tx: Tx) => {
    const ctx = { tx, tenantId, actor, permissions: new Set<never>() };
    const found = await tx.rfqSupplier.findFirst({ where: { tenantId, linkId } });
    if (!found) throw invalidLink();
    // A cancelled request cannot be locked, and must not answer differently from other dead links.
    await lockDocument(ctx, 'rfq', found.rfqId).catch((error: unknown) => {
      throw error instanceof AppError ? invalidLink() : error;
    });
    // Read again: it may have been switched off while waiting for the lock.
    const row = await tx.rfqSupplier.findFirst({ where: { tenantId, linkId, party: { isActive: true, isSupplier: true } }, include: { rfq: true } });
    if (!row || row.rfq.isCancelled || closesOn(row.rfq) < todayInIndia() || (await orderOfRfq(ctx, row.rfqId))) throw invalidLink();
    return work(ctx, { rfqId: row.rfqId, partyId: row.partyId });
  });
}

async function pageOf(ctx: Ctx, rfqId: string, partyId: string): Promise<QuotePage> {
  const { tx, tenantId } = ctx;
  const c = await contentOf(ctx, rfqId, partyId);
  // Only what they typed themselves is shown back: notes written by the company are not for them.
  const mine = await tx.supplierQuote.findFirst({
    where: { tenantId, rfqId, partyId, isCancelled: false, bySupplier: true },
    include: { supplierQuoteLine_quote: true },
  });
  return {
    buyer: { name: c.from, contact: c.contact || null },
    supplier: c.supplier.party.name,
    number: c.number,
    deliverTo: c.address,
    notes: c.rfq.notes,
    closesOn: closesOn(c.rfq),
    lines: c.rfq.rfqLine_rfq.map((line) => ({ id: line.id, item: line.item.name, quantity: plain(line.unitQuantity), unit: line.unit.code })),
    quote: mine
      ? {
          sentAt: mine.createdAt.toISOString(),
          reference: mine.reference,
          validUntil: mine.validUntil ? fromDate(mine.validUntil) : null,
          deliveryDays: mine.deliveryDays,
          paymentTerms: mine.paymentTerms,
          freight: mine.freight.toFixed(2),
          notes: mine.notes,
          lines: mine.supplierQuoteLine_quote.map((line) => ({
            rfqLineId: line.rfqLineId,
            price: plain(line.price),
            discount: plain(line.discount),
            gstRate: plain(line.gstRate),
          })),
        }
      : null,
  };
}

export const openQuotePage = (token: string): Promise<QuotePage> => byLink(token, (ctx, at) => pageOf(ctx, at.rfqId, at.partyId));

export const sendQuote = (token: string, reply: SupplierReply): Promise<QuotePage> =>
  byLink(token, async (ctx, { rfqId, partyId }) => {
    const { tx, tenantId } = ctx;
    await assertPaid(tx, tenantId).catch((error: unknown) => {
      // The buyer's bills are no business of the supplier.
      throw error instanceof AppError && error.code === 'account_read_only' ? new AppError('link_invalid', 'This link is no longer valid') : error;
    });
    if ((await tx.supplierQuote.count({ where: { tenantId, rfqId, partyId } })) >= MOST_ANSWERS) {
      throw new AppError('rate_limited', 'Too many answers were sent');
    }
    if (reply.validUntil && reply.validUntil < todayInIndia()) throw invalid('validUntil', 'Before the quote');
    await writeQuote(ctx, rfqId, { ...reply, partyId, date: todayInIndia() }, true);
    const supplier = await tx.party.findUniqueOrThrow({ where: { tenantId_id: { tenantId, id: partyId } } });
    await notify(tx, tenantId, await membersWith(tx, 'rfqs.manage'), 'supplier_quote', { name: supplier.name });
    return pageOf(ctx, rfqId, partyId);
  });
