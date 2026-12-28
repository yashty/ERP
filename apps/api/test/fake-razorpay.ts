import { createHmac, randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';

/**
 * Stands in for Razorpay in tests: the same addresses, fields and signed messages, but no money. It keeps
 * its subscriptions in memory. Run it alone for the browser tests: node apps/api/test/fake-razorpay.ts
 */
interface Subscription {
  id: string;
  plan_id: string;
  quantity: number;
  status: string;
  start_at: number | null;
  current_end: number | null;
  paid_count: number;
  short_url: string;
  has_scheduled_changes: boolean;
  notes: Record<string, string>;
}
const MONTH = 30 * 24 * 60 * 60;
const now = () => Math.floor(Date.now() / 1000);

interface Options {
  port: number;
  keyId: string;
  keySecret: string;
  webhookSecret: string;
  webhookUrl?: string;
  returnTo?: string;
}

export class FakeRazorpay {
  readonly subscriptions = new Map<string, Subscription>();
  /** Every change sent to us, to check what was asked. */
  readonly calls: { method: string; path: string; body: Record<string, unknown> }[] = [];
  down = false;
  private readonly server: Server;

  private readonly options: Options;

  constructor(options: Options) {
    this.options = options;
    this.server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        const text = Buffer.concat(chunks).toString();
        const url = new URL(req.url ?? '/', 'http://localhost');
        const reply = (status: number, body: unknown) => {
          res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
        };
        // Browsers ask for this by themselves on the payment page. A refusal would count as a page error.
        if (url.pathname === '/favicon.ico') return void res.writeHead(204).end();
        const page = /^\/pay\/(\w+)(\/done)?$/.exec(url.pathname);
        if (page?.[1]) {
          if (!page[2]) {
            res.writeHead(200, { 'Content-Type': 'text/html' }).end(`<h1>Test payment</h1><a href="/pay/${page[1]}/done">Pay</a>`);
            return;
          }
          void this.pay(page[1]).then(() => res.writeHead(302, { Location: this.options.returnTo ?? '/' }).end());
          return;
        }
        if (this.down) return reply(503, {});
        const expected = `Basic ${Buffer.from(`${options.keyId}:${options.keySecret}`).toString('base64')}`;
        if (req.headers.authorization !== expected) return reply(401, refusal('Authentication failed'));
        const body = (text ? JSON.parse(text) : {}) as Record<string, unknown>;
        this.calls.push({ method: req.method ?? '', path: url.pathname, body });
        const result = this.answer(req.method ?? '', url.pathname, body);
        reply('error' in result ? 400 : 200, result);
      });
    });
  }

  private answer(method: string, path: string, body: Record<string, unknown>): object {
    if (method === 'POST' && path === '/v1/subscriptions') {
      if (typeof body.total_count !== 'number') return refusal('The total count field is required.');
      const id = `sub_${randomUUID().replaceAll('-', '').slice(0, 14)}`;
      const made: Subscription = {
        id,
        plan_id: String(body.plan_id),
        quantity: Number(body.quantity),
        status: 'created',
        start_at: typeof body.start_at === 'number' ? body.start_at : null,
        current_end: null,
        paid_count: 0,
        short_url: `http://localhost:${this.options.port}/pay/${id}`,
        has_scheduled_changes: false,
        notes: body.notes as Record<string, string>,
      };
      this.subscriptions.set(id, made);
      return made;
    }
    const [, id, cancel] = /^\/v1\/subscriptions\/(\w+)(\/cancel)?$/.exec(path) ?? [];
    const found = this.subscriptions.get(id ?? '');
    if (!found) return refusal('The id provided does not exist');
    if (method === 'PATCH') {
      if (found.status !== 'active') return refusal('Subscription cannot be updated in this state');
      if (body.schedule_change_at === 'cycle_end') found.has_scheduled_changes = true;
      else Object.assign(found, { plan_id: body.plan_id, quantity: body.quantity });
    }
    if (cancel) {
      if (body.cancel_at_cycle_end && found.status !== 'active') return refusal('No billing cycle is going on');
      if (!body.cancel_at_cycle_end) found.status = 'cancelled';
    }
    return found;
  }

  private get(id: string): Subscription {
    const found = this.subscriptions.get(id);
    if (!found) throw new Error(`No subscription ${id}`);
    return found;
  }

  /** The customer pays the first time, or a month is charged. */
  async pay(id: string): Promise<void> {
    const found = this.get(id);
    if (found.start_at && found.start_at > now()) {
      found.status = 'authenticated';
      await this.send(id, 'subscription.authenticated');
      return;
    }
    found.status = 'active';
    found.paid_count += 1;
    found.current_end = (found.current_end ?? now()) + MONTH;
    await this.send(id, 'subscription.charged', { id: `pay_${randomUUID().slice(0, 8)}`, amount: 12_345 });
  }

  message(id: string, event: string, payment?: { id: string; amount: number }) {
    const body = JSON.stringify({
      entity: 'event',
      event,
      contains: ['subscription'],
      payload: { subscription: { entity: this.get(id) }, ...(payment ? { payment: { entity: payment } } : {}) },
      created_at: now(),
    });
    return { body, signature: createHmac('sha256', this.options.webhookSecret).update(body).digest('hex'), eventId: randomUUID() };
  }

  private async send(id: string, event: string, payment?: { id: string; amount: number }): Promise<void> {
    if (!this.options.webhookUrl) return;
    const { body, signature, eventId } = this.message(id, event, payment);
    await fetch(this.options.webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Razorpay-Signature': signature, 'X-Razorpay-Event-Id': eventId },
      body,
    });
  }

  start(): Promise<void> {
    return new Promise((resolve) => this.server.listen(this.options.port, resolve));
  }
  stop(): Promise<void> {
    return new Promise((resolve) => this.server.close(() => resolve()));
  }
}
const refusal = (description: string) => ({ error: { code: 'BAD_REQUEST_ERROR', description } });

if (process.argv[1] === import.meta.filename) {
  const fake = new FakeRazorpay({
    port: 4500,
    keyId: 'rzp_test_key',
    keySecret: 'test-key-secret',
    webhookSecret: 'test-webhook-secret',
    webhookUrl: 'http://localhost:4000/api/v1/webhooks/razorpay',
    returnTo: 'http://localhost:3000/companies',
  });
  await fake.start();
  console.log('Fake Razorpay started');
}
