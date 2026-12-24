import { createHash } from 'node:crypto';
import type { EDocument, EWayBillInput } from '@erp/shared';
import { config } from '../../kernel/config.ts';

/** Everything the portal needs. Written down when queued, so what is sent is what was posted. */
export interface EDocumentPayload {
  documentKind: 'invoice' | 'credit_note' | 'debit_note';
  number: string;
  date: string;
  seller: unknown;
  buyer: unknown;
  shipTo: unknown;
  placeOfSupply: string | null;
  total: string;
  lines: unknown[];
  transport?: EWayBillInput;
}

/** The portal understood us and said no. Trying again without a change is pointless. */
export class Refused extends Error {}

/**
 * What a real provider (a GSP) must offer. `submit` must give the same answer when the same document
 * is sent twice, because a job can be repeated after a crash. Any error other than `Refused` means
 * "try later".
 */
export interface EDocumentProvider {
  isTest: boolean;
  submit(
    kind: EDocument['kind'],
    document: EDocumentPayload,
  ): Promise<{ referenceNumber: string; acknowledgedAt: Date; validUntil: Date | null; qrText: string | null }>;
  cancel(kind: EDocument['kind'], referenceNumber: string, reason: string): Promise<void>;
}

/**
 * Makes up answers, marked as such, for development and tests. It never talks to the portal.
 * Write "refuse" or "down" in the buyer's name to see how the app copes.
 */
const test: EDocumentProvider = {
  isTest: true,
  submit: (kind, document) => {
    const buyer = (document.buyer as { name?: string }).name?.toLowerCase() ?? '';
    if (buyer.includes('refuse')) return Promise.reject(new Refused('Test provider: this buyer is refused'));
    if (buyer.includes('down')) return Promise.reject(new Error('Test provider: the portal does not answer'));
    const hash = createHash('sha256').update(`${kind}|${JSON.stringify(document)}`).digest('hex');
    return Promise.resolve({
      referenceNumber: `TEST-${hash.slice(0, 24).toUpperCase()}`,
      acknowledgedAt: new Date(),
      validUntil: null,
      qrText: `TEST ONLY ${document.number}`,
    });
  },
  cancel: (_kind, _number, reason) =>
    reason.toLowerCase().includes('refuse') ? Promise.reject(new Refused('Test provider: too late to cancel')) : Promise.resolve(),
};

export const provider: EDocumentProvider | null = config.E_DOCUMENT_PROVIDER === 'test' ? test : null;
