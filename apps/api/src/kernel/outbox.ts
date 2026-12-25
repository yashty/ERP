import type { Tx } from './db.ts';

/** Events and their payloads. Payloads carry ids, never secrets or personal data. */
export interface OutboxEvents {
  'invitation.created': { invitationId: string };
  'import.confirmed': { importId: string };
  /** Read a photo of a supplier's bill. */
  'bill_photo.read': { photoId: string };
  'export.requested': { exportId: string };
  'e_document.submit': { eDocumentId: string };
  'e_document.cancel': { eDocumentId: string };
  /** Ask the payment provider how a subscription stands now. */
  'billing.sync': { providerId: string };
  /** Remind a customer of overdue bills. */
  'reminder.send': { reminderId: string };
  /** Email a request for quotation to one supplier. */
  'rfq.send': { rfqSupplierId: string; language: 'en' | 'hi' };
  'billing.reminder': { userId: string; type: string };
}
export type OutboxType = keyof OutboxEvents;

/** Record work to do after commit. It exists only if the transaction commits. */
export async function emit<K extends OutboxType>(
  tx: Tx,
  context: { tenantId: string; actorId: string },
  type: K,
  payload: OutboxEvents[K],
): Promise<string> {
  const { id } = await tx.outboxEvent.create({ data: { ...context, type, payload } });
  return id;
}
