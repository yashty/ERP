import { createServer, type Server } from 'node:http';

/**
 * Stands in for the service that reads photos of bills: the same address and fields, but it sees nothing and
 * answers what the test says. Run it alone for the browser tests: node apps/api/test/fake-bill-reader.ts
 */
const LINE = { name: '', quantity: '', unit: '', price: '', discountPercent: '', amount: '', batch: '', expiryDate: '', mrp: '' };
export const billText = ({ lines = [], ...more }: Record<string, unknown> & { lines?: Partial<typeof LINE>[] } = {}) => ({
  isSupplierBill: true, supplierName: '', supplierGstin: '', billNumber: '', billDate: '', dueDate: '',
  charges: '', cgst: '', sgst: '', igst: '', cess: '', total: '', ...more,
  lines: lines.map((line) => ({ ...LINE, ...line })),
});

interface Asked {
  model: string;
  max_tokens: number;
  output_config: { format: { type: string; schema: Record<string, unknown> } };
  messages: { role: string; content: { type: string; text?: string; source?: { type: string; media_type: string; data: string } }[] }[];
}
interface Answer {
  status?: number;
  stop?: string;
  text?: string;
}

export class FakeBillReader {
  readonly asked: Asked[] = [];
  answer: Answer = {};
  private readonly server: Server;
  private readonly port: number;

  constructor(port: number, key: string) {
    this.port = port;
    this.server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        const reply = (status: number, body: unknown) => res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
        const refuse = (status: number, type: string) => reply(status, { type: 'error', error: { type, message: 'Refused' } });
        if (req.method !== 'POST' || req.url !== '/v1/messages') return refuse(404, 'not_found_error');
        if (req.headers['x-api-key'] !== key) return refuse(401, 'authentication_error');
        const body = JSON.parse(Buffer.concat(chunks).toString()) as Asked;
        const image = body.messages[0]?.content[0]?.source;
        const strict = JSON.stringify(body.output_config.format.schema);
        // The real service refuses these.
        if (!req.headers['anthropic-version'] || image?.media_type !== 'image/jpeg' || image.type !== 'base64' || !strict.includes('"additionalProperties":false') || /\$schema|minLength|maximum/.test(strict)) {
          return refuse(400, 'invalid_request_error');
        }
        this.asked.push(body);
        const { status = 200, stop = 'end_turn', text = JSON.stringify(billText()) } = this.answer;
        if (status !== 200) return refuse(status, 'api_error');
        reply(200, {
          id: 'msg_test', type: 'message', role: 'assistant', model: body.model, stop_reason: stop,
          content: [{ type: 'thinking', thinking: '', signature: 'x' }, { type: 'text', text }],
          usage: { input_tokens: 3000, output_tokens: 700 },
        });
      });
    });
  }

  start = () => new Promise<void>((resolve) => this.server.listen(this.port, resolve));
  stop = () => new Promise<void>((resolve) => this.server.close(() => resolve()));
}

if (process.argv[1] === import.meta.filename) {
  const reader = new FakeBillReader(4502, 'test-reader-key');
  const day = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
  reader.answer = {
    text: JSON.stringify(billText({
      supplierName: 'BHARAT MILLS', billNumber: 'BM/77', billDate: day, cgst: '25', sgst: '25', total: '1,050.00',
      lines: [
        { name: 'Basmati Rice', quantity: '10', unit: 'PCS', price: '80', amount: '800' },
        { name: 'SOAP LUX 100G', quantity: '20', unit: 'NOS', price: '10', amount: '200' },
      ],
    })),
  };
  await reader.start();
  console.log('Fake bill reader started');
}
