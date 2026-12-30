# Phase 4: Payments Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Customers pay for orders through a payment provider, and get their money back when an order is cancelled or rejected. Nobody pays twice or loses a refund, even when messages are repeated, late or lost.

**Architecture:** Our API asks the provider for a payment page. The provider reports the result with a signed webhook, and only that webhook makes an order `paid`. A refund is written to an outbox table in the same transaction as the cancelled order; a relay sends it afterwards, with retries. The provider is a small fake one that runs on the laptop.

**Tech Stack:** `@nestjs/http-client`, `@nestjs/webhooks`, `@nestjs/outbox`, `@nestjs/idempotency`, on NestJS 12, Drizzle and PostgreSQL 17

**Spec:** `docs/superpowers/specs/2026-12-28-food-delivery-design.md` (sections "Order rules" and "Technical choices")

**Docs to read first:** https://docs.nestjs.com/tutorials/payments-webhooks.md, and the chapters `http/webhooks.md`, `reliability/outbox.md`, `reliability/idempotency.md`, `application/http-client.md`

## Scope decisions

- **A fake payment provider**, as the spec says. It shows a page with "Pay" and "Decline" buttons and never asks for card details. No account is needed. Its API is shaped like Stripe's and its webhooks follow Standard Webhooks, so a real provider can replace it.
- **`POST /admin/orders/:id/mark-paid` is removed.** Only the provider's webhook marks an order paid.
- **A declined payment changes nothing.** The order stays `pending_payment` and the customer can try again on the same page.
- **A payment for an order that can't be paid is refunded:** it was cancelled meanwhile, it is already paid, or the amount is wrong.
- **Refunds are always for the full amount.** The provider confirms a refund in its answer, not with another webhook.
- **Unpaid orders still aren't cancelled after 15 minutes.** That needs scheduled jobs (phase 5). So does deleting old idempotency keys and processed message ids.
- **`POST /orders` requires an `Idempotency-Key` header.** One small gap stays: if the server dies after saving the order but before saving the answer, a retry creates a second, unpaid order. It costs no money.
- Two leftovers from the phase 3 review go into Task 7: the admin's order list shows who is involved, and a claimed delivery shows the city.

## Global Constraints

- Everything in the constraints of phases 1 to 3 still applies: whole paise, strict bodies, 404 for somebody else's data, `tx` for every query in a transaction, rows locked in id order, PostgreSQL on port 5433 only, never print or overwrite `.env` values (append only), no real secrets in tests, never commit on `main`.
- **No network call inside a database transaction.**
- **Trust only the signed webhook.** The browser coming back from the payment page proves nothing.
- The signature is checked on the raw body. Secrets never appear in answers or logs.
- Every request to the provider that moves money carries an idempotency key: `order-<orderId>` to create a payment, `refund-<paymentId>` to refund it.
- The webhook answers 200 to an event it can never apply; otherwise the provider repeats it for days.
- The app and its tests run without internet and without any account.
- Work on `feature/phase-4-payments`.

## Review Focus

1. The customer cancels at the same moment the payment arrives: the order is paid, or it is cancelled and the money goes back. Never cancelled with the money kept. (Tasks 3, 4)
2. The provider sends one event twice, at the same moment, or two different events for one payment: the order is paid once and nothing is refunded. (Task 3)
3. The provider is down, or its answer to a refund gets lost: the refund is retried and the money goes back once. (Task 4)
4. The app stops right after the order is cancelled, before the refund is sent: the refund is sent after the restart. (Task 4)
5. A phone sends the same order twice because the answer got lost: one order, and both answers are the same. (Task 6)

## How money moves

```
Customer            Our API               Provider
   │ POST /orders/7/payment                  │
   │──────────────────▶│ create payment      │
   │                   │────────────────────▶│
   │◀── checkoutUrl ───│◀────────────────────│
   │ pays on the provider's page             │
   │────────────────────────────────────────▶│
   │                   │◀── signed webhook ──│   order 7 is paid
```

| When | Payment | Order |
|---|---|---|
| Webhook `payment.succeeded`, order `pending_payment`, right amount | saved as `succeeded` | `paid` |
| The same, but the order is cancelled, already paid by another payment, or the amount is wrong | saved as `refund_pending` | unchanged |
| Webhook `payment.failed` | not saved | unchanged |
| A paid order is cancelled or rejected | `succeeded` → `refund_pending` | `cancelled` or `rejected` |
| The provider confirmed the refund | `refund_pending` → `refunded` | unchanged |

## Endpoints

| Endpoint | Who | Success |
|---|---|---|
| `POST /orders/:id/payment` | customer | 200 `{ paymentId, checkoutUrl }`; the same payment every time |
| `GET /orders/:id/payments` | customer | 200 `{ items: { amountPaise, status, createdAt }[] }`, newest first |
| `POST /webhooks/payments` | the provider, by signature | 200 |
| `GET /admin/failed-refunds` | admin | 200, refunds that used up their retries |
| `POST /admin/failed-refunds/:id/retry` | admin | 200 |
| `POST /admin/orders/:id/mark-paid` | | removed |

## Tables

**`payments`:** `id`, `order_id` → orders (restrict), `provider_payment_id` text unique, `amount_paise` bigint check `> 0`, `status` enum `succeeded`, `refund_pending`, `refunded`, `created_at`, `refunded_at` nullable. Index on `order_id`. `order_id` isn't unique: a second payment for one order must be saved to be refunded.

**`idempotency_keys`:** as in the idempotency chapter.

**`nest_outbox.*`:** belong to `@nestjs/outbox`. They are created by our own migration (`drizzle-kit generate --custom`, filled from `npx @nestjs/outbox sql --statement-breakpoints`), with the store's `migrate` option off, so migrations stay one separate step.

## Settings

| Name | Example | Meaning |
|---|---|---|
| `PAYMENTS_API_URL` | `http://localhost:4000` | The provider's API |
| `PAYMENTS_API_KEY` | `local-provider-key` | Our key at the provider |
| `PAYMENTS_WEBHOOK_SECRET` | `whsec_…` | Checks the provider's signatures |
| `OUTBOX_RELAY` | `on` (default) or `off` | Off in tests, which run the relay themselves |

## Files

| File | Responsibility |
|---|---|
| `fake-provider/server.ts` | The fake provider: API, payment page, signed webhooks. `npm run provider` runs it with plain Node; e2e tests start it in-process |
| `src/payments/provider.client.ts` | The only code that calls the provider |
| `src/payments/payments.{module,controller,service,repository,schemas}.ts` | Starting and listing payments |
| `src/payments/payment-webhooks.controller.ts` | Receives the provider's webhooks |
| `src/payments/refunds.{module,service,handler}.ts` | Asks for refunds and sends them. Doesn't import orders, so orders can use it |
| `src/payments/failed-refunds.controller.ts` | The admin's view of refunds that gave up |
| `src/common/idempotency.store.ts` | Keeps idempotency keys in PostgreSQL |

Modules depend in one direction: `PaymentsModule` → `OrdersModule` → `RefundsModule`.

---

### Task 1: Start a payment

**Concepts:** how payment providers work and why we never see the card, calling another company's API (timeouts, retries, 502 and 504), an idempotency key towards the provider.

**Files:**
- Create: `fake-provider/server.ts`, `src/payments/{provider.client,payments.module,payments.controller,payments.service,payments.schemas}.ts`, `test/support/provider.ts`
- Modify: `src/config/env.ts`, `src/app.module.ts`, `package.json`, `.env.example`, `vitest.config.e2e.ts`, `README.md` (endpoint row), the user's `.env` (append)
- Test: `test/payments.e2e-spec.ts`, `src/config/env.spec.ts`

**Interfaces:**
- Consumes: `OrdersService.get(id, scope)`, `OrderPolicy.order`.
- Produces:
  - `startFakeProvider({ port, apiKey, webhookUrl, webhookSecret }): Promise<FakeProvider>`, with `FakeProvider = { url; payments: Map<string, ProviderPayment>; refunds: Map<string, number>; failNext(count: number, status?: number): void; loseNextAnswer(): void; close(): Promise<void> }`. `loseNextAnswer` does the work, then drops the connection. `failNext` and `loseNextAnswer` affect only `/v1/*`.
  - Provider API: `POST /v1/payments` `{ amount, currency: 'INR', reference }` and `POST /v1/refunds` `{ paymentId }`, both with a bearer key and `Idempotency-Key`. The same key returns the first result; the same key with another body answers 422.
  - `ProviderClient.createPayment({ orderId, amountPaise }): Promise<{ id; checkoutUrl }>`
  - `PaymentsService.start(customerId, orderId): Promise<{ paymentId; checkoutUrl }>`
  - Timeout 5 s for each attempt, 3 attempts, also for `POST`, because the key makes it safe.

- [ ] **Step 1: Write the failing tests**

```ts
it('gives the customer a payment page for the order total')
it('gives the same payment when asked twice, or twice at the same moment')
it('tries again when the provider fails once')                  // failNext(1): 200, one payment
it('makes one payment when the first answer gets lost')         // loseNextAnswer(): 200, one payment
it('answers 502 while the provider is down')                    // failNext(3); the order is unchanged
it('answers 409 for an order that is paid or cancelled')
it("answers the same 404 for somebody else's order and a missing one")
it.each(['restaurant_owner', 'driver', 'admin'])('answers 403 for role %s')
// env.spec.ts
it('refuses a webhook secret that does not start with whsec_')
```

- [ ] **Step 2: Run** `npm test` and `npm run test:e2e`. Expected: the new tests FAIL.
- [ ] **Step 3: Implement.** Read the order, then call the provider outside any transaction. Errors go through `toHttpException`. The payment page is plain HTML with two buttons and says that it is a fake provider and no money moves.
- [ ] **Step 4: Run** both. Expected: PASS.
- [ ] **Step 5: Commit** `feat: start a payment at a fake provider`

---

### Task 2: Receive the provider's webhook

**Concepts:** what a webhook is, HMAC signatures, why the raw body matters, replay attacks and the timestamp.

**Files:**
- Create: `src/payments/payment-webhooks.controller.ts`, a custom migration `outbox`
- Modify: `src/main.ts` (`rawBody: true`, `enableShutdownHooks()`), `src/app.module.ts`, `test/support/{app,db}.ts`, `test/api-docs.e2e-spec.ts`, `README.md`
- Test: `test/payment-webhooks.e2e-spec.ts`

**Interfaces:**
- Consumes: `FakeProvider`, `PAYMENTS_WEBHOOK_SECRET`.
- Produces: `POST /webhooks/payments` with `@VerifyWebhook('payments')`, `@Public()`, `@SkipThrottle()`. Event: `{ type: 'payment.succeeded' | 'payment.failed'; timestamp; data: { id; amount; currency; reference; status } }`, checked with a Zod schema after the signature. `createTestApp` also passes `rawBody: true`. `resetDb` also empties `nest_outbox`.

- [ ] **Step 1: Write the failing tests**

```ts
it('accepts an event signed with our secret')
it('answers 401 without a signature, and with a wrong secret')
it('answers 401 when one byte of the body was changed after signing')
it('answers 401 for a signed event older than 5 minutes')        // a recorded request sent again
it('answers 200 to an event it does not know, and changes nothing')
it('answers 200 to an event whose reference is not an order id')
```

- [ ] **Step 2: Run** `npm run test:e2e`. Expected: the new tests FAIL.
- [ ] **Step 3: Implement** the module setup and a handler that only checks and logs the event. The API docs test treats this route as locked by its signature, not by a token.
- [ ] **Step 4: Run** `npm run test:e2e`. Expected: PASS.
- [ ] **Step 5: Commit** `feat: receive signed payment webhooks`

---

### Task 3: Paid exactly once

**Concepts:** at-least-once delivery, an inbox of processed message ids, duplicates against two different events for one fact, events that arrive late.

**Files:**
- Create: `src/payments/payments.repository.ts`, a migration `payments`
- Modify: `src/db/schema.ts`, `src/orders/{order-actions,orders.service,admin-orders.controller}.ts`, `src/payments/{payment-webhooks.controller,payments.service,payments.controller,payments.module,payments.schemas}.ts`, `test/support/db.ts`, `test/order-status.e2e-spec.ts`, `README.md`
- Test: `test/payment-webhooks.e2e-spec.ts`, `test/payments.e2e-spec.ts`

**Interfaces:**
- Produces:
  - `OrderScope` gains `{ by: 'provider' }`; `markPaid` is `by: 'provider'`. The admin's `mark-paid` route is gone.
  - `OrdersService.markPaid(tx: Tx, orderId: number, amountPaise: number): Promise<boolean>`: one conditional `UPDATE` on status and total; false when nothing changed
  - `PaymentsService.record(tx: Tx, event): Promise<void>`: saves the payment as in "How money moves"
  - `GET /orders/:id/payments`
  - Test helper `addPayment(db, { orderId, amountPaise?, status?, providerPaymentId? }): Promise<number>`

- [ ] **Step 1: Write the failing tests**

```ts
it('marks the order paid after the customer pays on the page')   // the whole trip through the fake provider
it('leaves the order unpaid when the card is declined, and lets the customer pay later')
it('changes nothing when one event arrives twice, or 5 times at once')
it('changes nothing when a second event reports the same payment')
it('keeps the money for refund when the order was cancelled meanwhile')   // refund_pending, order cancelled
it('keeps a second payment for a paid order for refund')
it('keeps a payment of the wrong amount for refund, and the order unpaid')
it('answers 200 for an order that does not exist')
it('answers 500 and forgets the event when saving fails, so a retry works')
it("lists my order's payments, and answers 404 for somebody else's order")
```

- [ ] **Step 2: Run** `npm run test:e2e`. Expected: the new tests FAIL.
- [ ] **Step 3: Implement.** `processInTransaction` records the event id. Insert the payment with `ON CONFLICT (provider_payment_id) DO NOTHING`; no row means another event reported it already.
- [ ] **Step 4: Run** `npm run test:e2e`. Expected: PASS.
- [ ] **Step 5: Commit** `feat: mark orders paid from the provider's webhook`

---

### Task 4: Refunds that can't get lost

**Concepts:** the dual-write problem, the transactional outbox, a relay with retries and growing waits, at-least-once sending with an idempotent receiver.

**Files:**
- Create: `src/payments/{refunds.module,refunds.service,refunds.handler}.ts`
- Modify: `src/app.module.ts`, `src/orders/{orders.service,orders.module}.ts`, `src/payments/{provider.client,payments.service,payments.repository}.ts`
- Test: `test/refunds.e2e-spec.ts`

**Interfaces:**
- Produces:
  - `RefundsService.refundOrder(tx: Tx, orderId: number): Promise<void>`: every `succeeded` payment of the order becomes `refund_pending`, with one outbox message `payment.refund` `{ paymentId: number }` each. `OrdersService.perform` calls it when an action returns stock.
  - `RefundsService.request(tx: Tx, paymentId: number): Promise<void>`: the message for a payment saved as `refund_pending`
  - `ProviderClient.refund(providerPaymentId, paymentId): Promise<void>`
  - Retries: 10 attempts, first wait 1 s, at most 1 minute. A 4xx other than 408 and 429 isn't retried (`NonRetryableMessageError`).

- [ ] **Step 1: Write the failing tests** (they call `relay.runOnce()`)

```ts
it('refunds a paid order when the customer cancels it')          // refund_pending, relay, refunded
it('refunds a paid order when the restaurant rejects it')
it('sends no refund when an unpaid order is cancelled')
it('refunds a payment that came after the order was cancelled')
it('sends nothing when the cancelling transaction fails')
it('tries again when the provider is down, and refunds once')
it('refunds once when the provider\'s answer gets lost')         // loseNextAnswer()
it('sends the refund after a restart')                           // close the app, start a new one
it('never keeps the money when paying and cancelling at the same moment')   // 20 rounds
```

- [ ] **Step 2: Run** `npm run test:e2e`. Expected: the new tests FAIL.
- [ ] **Step 3: Implement.** The handler reads the payment, calls the provider with no transaction open, then sets `refunded` where the status is `refund_pending`.
- [ ] **Step 4: Run** `npm run test:e2e`, and the new file 5 times. Expected: PASS every time.
- [ ] **Step 5: Commit** `feat: refund cancelled and rejected orders`

---

### Task 5: Refunds that gave up

**Concepts:** permanent and temporary errors, dead letters, why a person must be able to see and retry them.

**Files:**
- Create: `src/payments/failed-refunds.controller.ts`
- Modify: `src/payments/{refunds.module,refunds.service,payments.schemas}.ts`, `src/orders/order.policy.ts` or a new `src/payments/payment.policy.ts`, `README.md`
- Test: `test/refunds.e2e-spec.ts`

**Interfaces:**
- Consumes: `OutboxDeadLetters.list({ topic })`, `.requeue(id)`.
- Produces: `FailedRefund = { id: string; paymentId; orderId; amountPaise; error: string; failedAt }`. `error` is a short text such as "The provider answered 500", never the provider's raw answer.

- [ ] **Step 1: Write the failing tests**

```ts
it('gives up after 10 failures, and shows the refund to an admin')   // move Date forward between runs
it('gives up at once when the provider refuses the refund')          // 422
it('refunds after an admin retries it')
it('answers 404 when retrying an unknown refund, or one that was retried already')
it.each(['customer', 'restaurant_owner', 'driver'])('answers 403 for role %s')
```

- [ ] **Step 2: Run** `npm run test:e2e`. Expected: the new tests FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm run test:e2e`. Expected: PASS.
- [ ] **Step 5: Commit** `feat: let admins see and retry failed refunds`

---

### Task 6: One tap, one order

**Concepts:** idempotency keys from our own clients, why a mobile app retries, the same key with a different body, HTTP methods that are idempotent by nature.

**Files:**
- Create: `src/common/idempotency.store.ts`, a migration `idempotency_keys`
- Modify: `src/db/schema.ts`, `src/app.module.ts`, `src/orders/customer-orders.controller.ts` (`@Idempotent({ required: true })`, `ApiHeader`), `test/support/db.ts`, tests that place orders, `README.md`
- Test: `test/idempotency.e2e-spec.ts`

**Interfaces:**
- Produces: `POST /orders` needs `Idempotency-Key`. `scope` is the user's id. Answers are kept 24 hours. The store follows the chapter and passes the package's contract tests if it exports them.

- [ ] **Step 1: Write the failing tests**

```ts
it('answers 400 without a key')
it('gives the same order for the same key, and takes the stock once')
it('makes one order when the same request arrives 5 times at once')  // 201 or 409 with Retry-After, never 2 orders
it('answers 422 for the same key with another order')
it('keeps the keys of two customers apart')
it('repeats a 409 for the same key, and accepts a new key after a restock')
it('remembers the key after a restart')
```

- [ ] **Step 2: Run** `npm run test:e2e`. Expected: the new tests FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm run test:e2e`. Expected: PASS.
- [ ] **Step 5: Commit** `feat: make placing an order safe to retry`

---

### Task 7: Leftovers and final check

**Files:**
- Modify: `src/orders/{orders.schemas,orders.repository,orders.service,admin-orders.controller}.ts`, `src/deliveries/*`, `src/db/seed.ts` (payments for the seeded paid orders; empties the new tables), `README.md`
- Test: `test/order-status.e2e-spec.ts`, `test/deliveries.e2e-spec.ts`, `test/seed.e2e-spec.ts`

- [ ] **Step 1: Write the failing tests**, then implement:
  - `it('shows an admin the customer, the driver and the last change of an order')`: `AdminOrder = Order & { customerId; driverId: number | null; statusChangedAt }`
  - `it('shows the driver the city of a claimed order')`: `Delivery = Order` with `restaurant.city`
  - `it('adds a payment for each seeded order')`
- [ ] **Step 2: Update `README.md`:** how to run the provider, a payment walk-through, refunds, `Idempotency-Key`, the new settings, and "restart the provider after seeding, because order ids start again from 1".
- [ ] **Step 3: Verify** in parallel: `npx tsc --noEmit`, `npm run lint`, `npm test`, `npm run test:e2e`, `npm run build`. All pass.
- [ ] **Step 4: Demo** on the seeded test database: order, pay in the browser, reject, refund. Then stop the provider, cancel a paid order, start the provider again, and see the refund arrive.
- [ ] **Step 5: Commit** `docs: describe payments and refunds`

---

## Lesson after each task

Each task ends with a picture and example, small code, a short interview answer, then one question. Wait for the owner before the next task.

| Task | Show | Ask |
|---|---|---|
| 1 | Customer, our API and provider: who knows the card number | Why send an idempotency key to the provider? |
| 2 | A real and a forged webhook, side by side | Why isn't the "payment successful" page in the browser enough? |
| 3 | One event delivered three times | Why does the provider send the same event more than once? |
| 4 | A crash between "cancelled" and "refunded", with and without the outbox | Why not call the provider inside the transaction? |
| 5 | A refund's 10 tries, then a person | Which errors are worth retrying? |
| 6 | One tap, a lost answer, a second try | Why must the phone create the key, not the server? |
| 7 | One rupee's whole trip, there and back | How would you replace the fake provider with Razorpay or Stripe? |
