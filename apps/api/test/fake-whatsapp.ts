import { createHmac, randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';

/**
 * Stands in for Meta's WhatsApp Cloud API in tests: the same address, fields and signed reports, but no
 * phone rings. Run it alone for the browser tests: node apps/api/test/fake-whatsapp.ts
 */
interface Message {
  to: string;
  template: { name: string; language: { code: string }; components: { parameters: { text: string }[] }[] };
  biz_opaque_callback_data: string;
}

export class FakeWhatsapp {
  readonly messages: Message[] = [];
  /** What to answer instead of taking the message. */
  refuse: { status: number; code: number } | null = null;
  private readonly server: Server;
  private readonly options: { port: number; token: string; phoneId: string; appSecret: string };

  constructor(options: FakeWhatsapp['options']) {
    this.options = options;
    this.server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        const reply = (status: number, body: unknown) => res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
        const refusal = (status: number, code: number) =>
          reply(status, { error: { message: `(#${code}) Refused`, type: 'OAuthException', code, fbtrace_id: 'x' } });
        if (req.method !== 'POST' || !new RegExp(`^/v\\d+\\.0/${options.phoneId}/messages$`).test(req.url ?? '')) return refusal(404, 100);
        if (req.headers.authorization !== `Bearer ${options.token}`) return refusal(401, 190);
        if (this.refuse) return refusal(this.refuse.status, this.refuse.code);
        const body = JSON.parse(Buffer.concat(chunks).toString()) as Message & { messaging_product: string; type: string };
        const values = body.template.components.flatMap((component) => component.parameters.map((parameter) => parameter.text));
        if (body.messaging_product !== 'whatsapp' || body.type !== 'template' || values.some((text) => !text || /\n|\t| {5}/.test(text))) return refusal(400, 100);
        this.messages.push(body);
        reply(200, {
          messaging_product: 'whatsapp',
          contacts: [{ input: body.to, wa_id: body.to }],
          messages: [{ id: `wamid.${randomUUID()}`, message_status: 'accepted' }],
        });
      });
    });
  }

  report(message: Message, status: string, code?: number) {
    const body = JSON.stringify({
      object: 'whatsapp_business_account',
      entry: [{ id: '1', changes: [{ field: 'messages', value: {
        messaging_product: 'whatsapp',
        metadata: { display_phone_number: '910000000000', phone_number_id: this.options.phoneId },
        statuses: [{
          id: 'wamid.x', status, timestamp: '1', recipient_id: message.to, biz_opaque_callback_data: message.biz_opaque_callback_data,
          ...(code ? { errors: [{ code, title: 'Undeliverable' }] } : {}),
        }],
      } }] }],
    });
    return { body, signature: `sha256=${createHmac('sha256', this.options.appSecret).update(body).digest('hex')}` };
  }

  start = () => new Promise<void>((resolve) => this.server.listen(this.options.port, resolve));
  stop = () => new Promise<void>((resolve) => this.server.close(() => resolve()));
}

if (process.argv[1] === import.meta.filename) {
  await new FakeWhatsapp({ port: 4501, token: 'test-whatsapp-token', phoneId: '1000', appSecret: 'test-app-secret' }).start();
  console.log('Fake WhatsApp started');
}
