/**
 * A small payment provider for development and tests. No money moves, and it
 * never asks for a card. Its API is shaped like Stripe's, and it signs its
 * webhooks the Standard Webhooks way, like many real providers.
 *
 * Run it with `npm run provider`. It forgets everything when it stops.
 */
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { signWebhook } from '@nestjs/webhooks/testing';

export type ProviderPayment = {
  id: string;
  /** Whole paise. */
  amount: number;
  currency: string;
  /** Whatever the shop sent: for us, the order's id. */
  reference: string;
  status: 'requires_payment' | 'succeeded';
  checkoutUrl: string;
};

export type FakeProviderOptions = {
  port: number;
  apiKey: string;
  webhookUrl: string;
  webhookSecret: string;
  /** The wait before a webhook that failed is sent again. */
  webhookRetryMs?: number;
};

export type FakeProvider = {
  url: string;
  payments: Map<string, ProviderPayment>;
  /** Refunded paise, by payment id. */
  refunds: Map<string, number>;
  /** The next API calls fail before doing anything. */
  failNext(count: number, status?: number): void;
  /** The next API call does its work, but its answer never arrives. */
  loseNextAnswer(): void;
  close(): Promise<void>;
};

type Answer = { status: number; body: object };

const WEBHOOK_ATTEMPTS = 5;

export async function startFakeProvider({
  port,
  apiKey,
  webhookUrl,
  webhookSecret: secret,
  webhookRetryMs = 2000,
}: FakeProviderOptions): Promise<FakeProvider> {
  const payments = new Map<string, ProviderPayment>();
  const refunds = new Map<string, number>();
  /** The first answer for each idempotency key, and the request it was for. */
  const answers = new Map<string, { request: string; answer: Answer }>();
  const failures: number[] = [];
  const stopping = new AbortController();
  let isNextAnswerLost = false;

  function createPayment(body: Record<string, unknown>): Answer {
    const { amount, currency, reference } = body;
    if (
      !Number.isInteger(amount) ||
      typeof currency !== 'string' ||
      typeof reference !== 'string'
    ) {
      return error(400, 'amount, currency and reference are required');
    }
    const id = `pay_${randomUUID()}`;
    const payment: ProviderPayment = {
      id,
      amount: amount as number,
      currency,
      reference,
      status: 'requires_payment',
      checkoutUrl: `${url}/pay/${id}`,
    };
    payments.set(id, payment);
    return { status: 201, body: { ...payment } };
  }

  function refund({ paymentId }: Record<string, unknown>): Answer {
    const payment = payments.get(String(paymentId));
    if (!payment) return error(404, 'No such payment');
    if (payment.status !== 'succeeded') return error(422, 'Not paid');
    if (refunds.has(payment.id)) {
      return error(422, 'Already refunded', 'already_refunded');
    }
    refunds.set(payment.id, payment.amount);
    return {
      status: 201,
      body: { paymentId: payment.id, amount: payment.amount },
    };
  }

  /** Runs a call once for each key. The same key gets the first answer again. */
  function once(
    path: string,
    key: string,
    body: Record<string, unknown>,
    run: (body: Record<string, unknown>) => Answer,
  ): Answer {
    const request = path + JSON.stringify(body);
    const first = answers.get(key);
    if (first) {
      return first.request === request
        ? first.answer
        : error(422, 'This key was used for another request');
    }
    const answer = run(body);
    if (answer.status < 400) answers.set(key, { request, answer });
    return answer;
  }

  async function api(path: string, req: IncomingMessage): Promise<Answer> {
    const text = await read(req);
    const failure = failures.shift();
    if (failure) return error(failure, 'Something went wrong');
    if (req.headers.authorization !== `Bearer ${apiKey}`) {
      return error(401, 'Wrong API key');
    }
    const key = req.headers['idempotency-key'];
    if (typeof key !== 'string') return error(400, 'Send an Idempotency-Key');
    const body = JSON.parse(text) as Record<string, unknown>;
    if (path === '/v1/payments') return once(path, key, body, createPayment);
    if (path === '/v1/refunds') return once(path, key, body, refund);
    return error(404, 'Not found');
  }

  /** Sends one event, and sends it again until the shop answers 2xx. */
  async function sendWebhook(type: string, data: object): Promise<void> {
    const id = `evt_${randomUUID()}`;
    const payload = { type, timestamp: new Date().toISOString(), data };
    for (let attempt = 1; attempt <= WEBHOOK_ATTEMPTS; attempt++) {
      // The same event id every time, so the shop can recognise it.
      const { body, headers } = signWebhook({
        scheme: 'standard',
        secret,
        id,
        payload,
      });
      try {
        const { ok } = await fetch(webhookUrl, {
          method: 'POST',
          headers,
          body,
          signal: AbortSignal.any([stopping.signal, AbortSignal.timeout(5000)]),
        });
        if (ok) return;
      } catch {
        // The shop is down or too slow: try again below.
      }
      if (stopping.signal.aborted) return;
      await new Promise((resolve) => setTimeout(resolve, webhookRetryMs));
    }
  }

  /** The page where the customer pays. */
  async function checkout(
    path: string,
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> {
    const [, , id, action] = path.split('/');
    const payment = payments.get(id);
    if (!payment) return html(res, 404, '<h1>No such payment</h1>');
    if (req.method === 'POST' && payment.status === 'requires_payment') {
      if (action === 'pay') payment.status = 'succeeded';
      const type = action === 'pay' ? 'payment.succeeded' : 'payment.failed';
      void sendWebhook(type, { ...payment });
      if (action !== 'pay') {
        return html(res, 200, page(payment, 'The payment was declined.'));
      }
    }
    html(res, 200, page(payment));
  }

  const server = createServer((req, res) => {
    const path = new URL(req.url ?? '/', 'http://provider').pathname;
    const handle = async () => {
      if (path.startsWith('/pay/')) return checkout(path, req, res);
      const { status, body } = await api(path, req);
      if (isNextAnswerLost) {
        isNextAnswerLost = false;
        res.destroy();
        return;
      }
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    handle().catch(() => {
      res.writeHead(400).end();
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    // Only this computer can reach it.
    server.listen(port, '127.0.0.1', resolve);
  });
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  return {
    url,
    payments,
    refunds,
    failNext(count, status = 500) {
      failures.push(...Array<number>(count).fill(status));
    },
    loseNextAnswer() {
      isNextAnswerLost = true;
    },
    async close() {
      stopping.abort();
      if (!server.listening) return;
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

const error = (status: number, message: string, code?: string): Answer => ({
  status,
  body: { error: message, code },
});

async function read(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString();
}

function html(res: ServerResponse, status: number, body: string): void {
  res.writeHead(status, { 'content-type': 'text/html; charset=utf-8' });
  res.end(`<!doctype html><meta name="viewport" content="width=device-width">
<title>Fake payment provider</title>
<style>body{font:16px system-ui;max-width:24rem;margin:4rem auto;padding:0 1rem}
form{display:inline}button{font:inherit;padding:.5rem 1rem;margin-right:.5rem}</style>
${body}`);
}

function page(payment: ProviderPayment, message = ''): string {
  const rupees = (payment.amount / 100).toFixed(2);
  const reference = payment.reference.replace(/[<>&"]/g, '');
  const buttons =
    payment.status === 'succeeded'
      ? '<p><strong>Paid.</strong> You can close this page.</p>'
      : `<form method="post" action="/pay/${payment.id}/pay"><button>Pay</button></form>
<form method="post" action="/pay/${payment.id}/decline"><button>Decline</button></form>`;
  return `<h1>₹${rupees}</h1>
<p>Order ${reference}</p>
<p>${message}</p>
${buttons}
<p><small>This is a fake provider for development. No money moves.</small></p>`;
}

// Runs only with `npm run provider`, not when a test imports this file.
if (process.argv[1] === import.meta.filename) {
  const setting = (name: string): string => {
    const value = process.env[name];
    if (!value) throw new Error(`${name} is missing in .env`);
    return value;
  };
  const { url } = await startFakeProvider({
    port: Number(new URL(setting('PAYMENTS_API_URL')).port),
    apiKey: setting('PAYMENTS_API_KEY'),
    webhookUrl: `http://localhost:${process.env.PORT ?? 3000}/webhooks/payments`,
    webhookSecret: setting('PAYMENTS_WEBHOOK_SECRET'),
  });
  console.log(`Fake payment provider on ${url}`);
}
