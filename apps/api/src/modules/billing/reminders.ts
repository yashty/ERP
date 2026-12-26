import { accountState, type Locale, type NOTIFICATION_TYPES } from '@erp/shared';
import { config } from '../../kernel/config.ts';
import type { Tx } from '../../kernel/db.ts';
import { sendMail } from '../../kernel/mail.ts';
import { membersWith, notify } from '../../kernel/notifications.ts';
import { emit } from '../../kernel/outbox.ts';
import { LIVE, SYSTEM } from './subscriptions.ts';

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
type Reminder = Extract<(typeof NOTIFICATION_TYPES)[number], 'trial_ending' | 'payment_late' | 'account_read_only'>;

/** The step that a company takes about now, if someone should hear of it. */
export function reminderFor(row: { trialEndsAt: Date; paidUntil: Date | null; live: boolean }, now: Date): Reminder | null {
  const at = (ms: number) => accountState(row, new Date(now.getTime() + ms)).state;
  if (at(0) === 'read_only' && at(-DAY) !== 'read_only') return 'account_read_only';
  if (at(0) === 'grace' && at(-DAY) !== 'grace') return 'payment_late';
  if (!row.live && at(2 * DAY) === 'trial' && at(3 * DAY) !== 'trial') return 'trial_ending';
  return null;
}

/** Runs once a day. Tells the people who can pay, in the app and by email. */
export async function remindToPay(tx: Tx, tenantId: string, now = new Date()): Promise<Reminder | null> {
  if (config.BILLING_PROVIDER === 'none') return null;
  const row = await tx.subscription.findUniqueOrThrow({ where: { tenantId } });
  const live = LIVE.includes(row.status) && !row.endsAtPeriodEnd;
  const type = reminderFor({ ...row, live }, now);
  if (!type) return null;
  // The job may run twice on one day.
  if (await tx.notification.findFirst({ where: { tenantId, type, createdAt: { gt: new Date(now.getTime() - 20 * HOUR) } } })) return null;
  const people = await membersWith(tx, 'billing.manage');
  await notify(tx, tenantId, people, type, {});
  // One job for each email, so a failure does not send the others again.
  for (const userId of people) await emit(tx, { tenantId, actorId: SYSTEM }, 'billing.reminder', { userId, type });
  return type;
}

/** Job handler for `billing.reminder`. */
export async function sendReminder(tx: Tx, tenantId: string, { userId, type }: { userId: string; type: string }): Promise<void> {
  const member = await tx.membership.findFirst({ where: { tenantId, userId, status: 'active' }, include: { user: true, tenant: true } });
  if (!member) return;
  const link = `${config.WEB_ORIGIN}/c/${tenantId}/billing`;
  await sendMail({ to: member.user.email, ...MAIL[member.user.locale as Locale][type as Reminder](member.tenant.name, link) });
}

type Template = (company: string, link: string) => { subject: string; text: string };
const MAIL: Record<Locale, Record<Reminder, Template>> = {
  en: {
    trial_ending: (company, link) => ({
      subject: `The free trial of ${company} ends in 3 days`,
      text: `Choose a plan to keep working without a break:\n${link}\n\nWithout a plan you have 7 more days. After that you can still see and download everything, but not add or change.\n`,
    }),
    payment_late: (company, link) => ({
      subject: `Payment is due for ${company}`,
      text: `You can work as usual for 7 more days. After that you can still see and download everything, but not add or change.\n\nPay here:\n${link}\n`,
    }),
    account_read_only: (company, link) => ({
      subject: `${company} is now read-only`,
      text: `The account is not paid. You can still see, print and download everything. To add and change again, pay here:\n${link}\n`,
    }),
  },
  hi: {
    trial_ending: (company, link) => ({
      subject: `${company} का मुफ़्त ट्रायल 3 दिन में खत्म होगा`,
      text: `बिना रुके काम जारी रखने के लिए प्लान चुनें:\n${link}\n\nप्लान न चुनने पर 7 दिन और मिलेंगे। उसके बाद आप सब कुछ देख और डाउनलोड कर सकेंगे, पर जोड़ या बदल नहीं सकेंगे।\n`,
    }),
    payment_late: (company, link) => ({
      subject: `${company} का भुगतान बाकी है`,
      text: `आप 7 दिन और सामान्य रूप से काम कर सकते हैं। उसके बाद आप सब कुछ देख और डाउनलोड कर सकेंगे, पर जोड़ या बदल नहीं सकेंगे।\n\nयहाँ भुगतान करें:\n${link}\n`,
    }),
    account_read_only: (company, link) => ({
      subject: `${company} अब केवल देखने के लिए है`,
      text: `खाते का भुगतान नहीं हुआ है। आप सब कुछ देख, प्रिंट और डाउनलोड कर सकते हैं। फिर से जोड़ने और बदलने के लिए यहाँ भुगतान करें:\n${link}\n`,
    }),
  },
};
