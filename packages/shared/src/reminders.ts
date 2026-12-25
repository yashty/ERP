import { z } from 'zod';
import { dateSchema, moneySchema } from './accounting.ts';

/** Reminding customers of overdue bills. */

export const REMINDER_CHANNELS = ['email', 'whatsapp'] as const;
export type ReminderChannel = (typeof REMINDER_CHANNELS)[number];
/** `sent` is all we learn about an email. `skipped`: it was paid before the message left. */
export const REMINDER_STATES = ['waiting', 'sent', 'delivered', 'read', 'failed', 'skipped'] as const;

const fields = {
  /** Send by itself every morning. */
  isEnabled: z.boolean(),
  byEmail: z.boolean(),
  byWhatsapp: z.boolean(),
  /** Days after the due date before the first one. */
  afterDays: z.number().int().min(0).max(365),
  /** Days between two. */
  everyDays: z.number().int().min(1).max(365),
  /** Smaller amounts are left alone. */
  minimum: moneySchema,
  language: z.enum(['en', 'hi']),
  /** 0 until it is saved for the first time. */
  rowVersion: z.number().int().min(0),
};
export const reminderSettingInputSchema = z
  .strictObject(fields)
  .refine((s) => !s.isEnabled || s.byEmail || s.byWhatsapp, { path: ['byEmail'] });
export type ReminderSettingInput = z.infer<typeof reminderSettingInputSchema>;
export const reminderSettingSchema = z.object({
  ...fields,
  minimum: z.string(),
  /** Whether WhatsApp is connected on this server, and how much of the month's messages is used. */
  whatsapp: z.object({ limit: z.number().int(), used: z.number().int() }).nullable(),
});
export type ReminderSetting = z.infer<typeof reminderSettingSchema>;

export const sendReminderSchema = z.strictObject({ channel: z.enum(REMINDER_CHANNELS) });
export const reminderListSchema = z.array(
  z.object({
    id: z.uuid(),
    partyId: z.uuid(),
    name: z.string(),
    channel: z.enum(REMINDER_CHANNELS),
    day: dateSchema,
    sentTo: z.string(),
    amount: z.string(),
    isAutomatic: z.boolean(),
    state: z.enum(REMINDER_STATES),
    error: z.string().nullable(),
  }),
);
export type ReminderList = z.infer<typeof reminderListSchema>;
export const reminderQuerySchema = z.object({ partyId: z.uuid().optional() });
