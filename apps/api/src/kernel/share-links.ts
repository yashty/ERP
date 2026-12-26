import { createHmac, timingSafeEqual } from 'node:crypto';
import type { Permission } from '@erp/shared';
import { validate as isUuid, v7 as uuidv7 } from 'uuid';
import { config } from './config.ts';
import { type Ctx, fromDate, toDate } from './context.ts';
import { withTenant } from './db.ts';
import { AppError, notFound } from './errors.ts';

/** Links that show one paper to a customer or supplier who has no login. */

export type SharedType =
  | 'sales_invoice'
  | 'sales_note'
  | 'sales_order'
  | 'customer_statement'
  | 'purchase_order'
  | 'purchase_return'
  | 'supplier_credit'
  | 'money_voucher';
export type PaperReader = Pick<Ctx, 'tx' | 'tenantId' | 'actor' | 'permissions'>;
interface Shared {
  id: string;
  /** For a statement. */
  range?: { from: string; to: string };
}
interface SharedPaper {
  /** What the paper itself needs. The link was made by someone who had it, and shows nothing else. */
  permissions: readonly Permission[];
  /** What the person who makes the link must have, when that is not the same. */
  toShare?: readonly Permission[];
  file: (ctx: PaperReader, what: Shared) => Promise<{ fileName: string; data: () => Promise<Buffer> }>;
}

const papers = new Map<SharedType, SharedPaper>();
/** Each module says how its own papers are drawn. */
export function onShared(type: SharedType, paper: SharedPaper): void {
  papers.set(type, paper);
}
function paperOf(type: string): SharedPaper {
  const paper = papers.get(type as SharedType);
  if (!paper) throw notFound();
  return paper;
}

const LINK_DAYS = 30;

/** Computed from the link's id, so the secret itself is stored nowhere. */
function linkToken(tenantId: string, linkId: string): string {
  const signature = createHmac('sha256', config.APP_SECRET).update(`share:${tenantId}:${linkId}`).digest('base64url');
  return `${tenantId}.${linkId}.${signature}`;
}

export async function createShareLink(ctx: Ctx, type: SharedType, what: Shared): Promise<{ url: string; expiresAt: string }> {
  const { tx, tenantId, actor, permissions } = ctx;
  const paper = paperOf(type);
  // Fails here, and not when the reader opens it, if there is nothing to show.
  await paper.file(ctx, what);
  for (const permission of paper.toShare ?? paper.permissions) if (!permissions.has(permission)) throw new AppError('forbidden', 'You may not see this in full');
  const id = uuidv7();
  const expiresAt = new Date(Date.now() + LINK_DAYS * 86_400_000);
  await tx.shareLink.create({
    data: {
      id,
      tenantId,
      documentType: type,
      documentId: what.id,
      expiresAt,
      ...(what.range ? { fromDate: toDate(what.range.from), toDate: toDate(what.range.to) } : {}),
      createdBy: actor.userId,
    },
  });
  return { url: `${config.WEB_ORIGIN}/api/v1/shared/${linkToken(tenantId, id)}`, expiresAt: expiresAt.toISOString() };
}

export async function openShareLink(token: string) {
  const [tenantId = '', linkId = ''] = token.split('.');
  const expected = Buffer.from(linkToken(tenantId, linkId));
  const given = Buffer.from(token);
  if (!isUuid(tenantId) || !isUuid(linkId) || expected.length !== given.length || !timingSafeEqual(expected, given)) throw notFound();
  return withTenant(tenantId, { userId: '' }, async (tx) => {
    const link = await tx.shareLink.findUnique({ where: { tenantId_id: { tenantId, id: linkId } } });
    if (!link || link.expiresAt <= new Date()) throw new AppError('link_invalid', 'This link is no longer valid');
    const { permissions, file } = paperOf(link.documentType);
    return file(
      { tx, tenantId, actor: { userId: link.createdBy }, permissions: new Set(permissions) },
      { id: link.documentId, ...(link.fromDate && link.toDate ? { range: { from: fromDate(link.fromDate), to: fromDate(link.toDate) } } : {}) },
    );
  });
}
