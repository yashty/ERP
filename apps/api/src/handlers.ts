import type { Handlers } from './kernel/jobs.ts';
import './modules/inventory/index.ts';
import './modules/sales/index.ts';
import { sendReminderMessage } from './modules/accounting/index.ts';
import { sendReminder, syncSubscription } from './modules/billing/index.ts';
import { sendInvitationMail } from './modules/identity/index.ts';
import { runImport } from './modules/masters/index.ts';
import { readPhotoJob, sendRfqMessage } from './modules/procurement/index.ts';
import { makeExport } from './modules/reporting/index.ts';
import { cancelEDocumentJob, submitEDocument } from './modules/tax/index.ts';

/** What the worker does for each kind of event. */
export const handlers: Handlers = {
  'invitation.created': sendInvitationMail,
  'import.confirmed': runImport,
  'bill_photo.read': readPhotoJob,
  'export.requested': makeExport,
  'billing.sync': syncSubscription,
  'reminder.send': sendReminderMessage,
  'rfq.send': sendRfqMessage,
  'billing.reminder': sendReminder,
  'e_document.submit': submitEDocument,
  'e_document.cancel': cancelEDocumentJob,
};
