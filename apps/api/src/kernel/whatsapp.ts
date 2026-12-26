import { z } from 'zod';
import { config } from './config.ts';

/**
 * WhatsApp messages through Meta's Cloud API. A business may write first only with a template that
 * Meta approved; the texts are in docs/runbook.md. Sources: docs/adr/0024-payment-reminders.md.
 */
export const whatsappReady = () => config.WHATSAPP_PROVIDER === 'cloud';

/** Codes that speak about this one number. Everything else is our setup, or passes. */
const NOT_THIS_NUMBER = new Set([131021, 131026, 131030, 131049, 131050]);

const answerSchema = z.object({ messages: z.array(z.object({ id: z.string() })).min(1) });
const refusalSchema = z.object({ error: z.object({ code: z.number(), message: z.string().optional() }) });

/** Full number without +. Numbers of 10 digits are Indian. */
export function whatsappNumber(phone: string | null): string | null {
  if (!phone) return null;
  const digits = phone.replaceAll(/\D/g, '');
  if (phone.trim().startsWith('+')) return digits.length >= 8 && digits.length <= 15 ? digits : null;
  const local = digits.replace(/^(0|91)(?=\d{10}$)/, '');
  return /^[6-9]\d{9}$/.test(local) ? `91${local}` : null;
}

/** Throws when trying again later may help. `refused`: this number cannot be reached. */
export async function sendTemplate(message: {
  to: string;
  template: string;
  language: string;
  values: string[];
  /** Comes back with every report about this message. */
  reference: string;
}): Promise<{ refused: string | null }> {
  const res = await fetch(`${config.WHATSAPP_API_URL}/${config.WHATSAPP_PHONE_ID}/messages`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${config.WHATSAPP_TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: message.to,
      type: 'template',
      template: {
        name: message.template,
        language: { code: message.language },
        // Line breaks and long spaces are refused inside a value.
        components: [{ type: 'body', parameters: message.values.map((text) => ({ type: 'text', text: text.replaceAll(/\s+/g, ' ').trim() })) }],
      },
      biz_opaque_callback_data: message.reference,
    }),
    redirect: 'error',
    signal: AbortSignal.timeout(15_000),
  });
  const data: unknown = await res.json().catch(() => null);
  if (res.ok) {
    answerSchema.parse(data);
    return { refused: null };
  }
  const code = refusalSchema.safeParse(data).data?.error.code;
  if (code !== undefined && NOT_THIS_NUMBER.has(code)) return { refused: String(code) };
  // Not the text of the answer: it can repeat the number.
  throw new Error(`WhatsApp refused with ${res.status}, code ${code ?? 'none'}`);
}

/** What Meta reports later. Only the parts we read; anything else may be added at any time. */
export const reportSchema = z.object({
  entry: z.array(
    z.object({
      changes: z.array(
        z.object({
          value: z.object({
            statuses: z
              .array(
                z.object({
                  status: z.string(),
                  biz_opaque_callback_data: z.string().optional(),
                  errors: z.array(z.object({ code: z.number() })).optional(),
                }),
              )
              .optional(),
          }),
        }),
      ),
    }),
  ),
});
