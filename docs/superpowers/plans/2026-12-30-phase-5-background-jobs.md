# Phase 5: Cache, Queues and Scheduled Jobs Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Menus load fast, orders nobody pays or answers end by themselves, and customers and admins get emails, without making any request wait.

**Architecture:** Redis is added next to PostgreSQL. It holds copies of menus (a cache) and the jobs of two BullMQ queues: `schedule`, whose jobs repeat every minute or hour, and `emails`. PostgreSQL stays the only source of truth: losing everything in Redis loses no order and no money. An email starts as an outbox message in the order's transaction, and the outbox handler puts it in the queue.

**Tech Stack:** Redis, `@nestjs/cache-manager` with `@keyv/redis`, `@nestjs/bullmq` with `bullmq` and `ioredis`, `@nestjs/mail`, Mailpit (a local inbox), on NestJS 12, Drizzle and PostgreSQL 17

**Spec:** `docs/superpowers/specs/2026-12-28-food-delivery-design.md` (sections "Order rules", "Phases" and "Technical choices")

**Docs to read first:** https://docs.nestjs.com/data/caching.md, `application/queues.md`, `application/mail.md`, `application/task-scheduling.md` (section "Running on several instances"), and https://docs.bullmq.io/guide/job-schedulers

## Scope decisions

- **Only the customer's menu is cached.** It is read far more often than it changes, and everybody gets the same one. Orders are never cached: each belongs to one person and must be right. The restaurant list stays uncached: every city and page would be its own key, and PostgreSQL answers it from an index.
- **Placing an order never reads the cache.** An old menu can show a sold-out dish for a moment; the order still answers 409.
- **Scheduled jobs use BullMQ job schedulers, not `@nestjs/schedule`.** `@Cron()` runs in every instance of the app and needs a lock; a job in a queue is taken by one worker. The lesson compares both.
- **A scan every minute, not one delayed job for each order.** A delayed job would be a second write next to the order (the dual-write problem), and lost with Redis. The scan finds every late order, also after an outage. An order can end up to a minute late.
- **Emails go outbox → queue → mail server.** The outbox makes sure an email isn't lost. The queue makes sure that slow emails don't hold back refunds in the same outbox.
- **An email can arrive twice** when the app stops after sending it and before noting that. SMTP has no idempotency key. A lost email would be worse.
- **Emails only go to Mailpit**, a fake inbox on this computer. A real mail service comes with the real deployment in phase 8.
- **One Redis for cache and queues.** It must never throw keys away (`noeviction`), because jobs are keys too. Every cache entry expires, so the cache stays small. Separate ones are discussed in phase 8.
- **An order that ended by itself is `cancelled`**, as the spec says. The email tells the customer why; the API doesn't yet.
- No new endpoints.

## Global Constraints

- Everything in the constraints of phases 1 to 4 still applies: `tx` for every query in a transaction, no network call inside a database transaction (Redis and mail are network calls too), PostgreSQL on port 5433 only, never print or overwrite `.env` values (append only), no real secrets in tests, never commit on `main`.
- **The app works without Redis:** menus, orders and payments answer as before, only slower. Emails and scheduled jobs wait.
- **Every job can run twice** (a worker can die in the middle), so each one checks the state in PostgreSQL first.
- Jobs hold ids, never names, emails or addresses. The worker reads those when it runs.
- Redis listens on `127.0.0.1:6380`, Mailpit on `127.0.0.1:1025` (SMTP) and `127.0.0.1:8025` (the inbox page). Tests use Redis database 1, the app uses 0.
- Work on `feature/phase-5-background-jobs`.

## Review Focus

1. The customer pays in the same second the order expires: the order is paid, or it is cancelled and the money goes back. Never both, never neither. (Tasks 3, 4)
2. Redis is down or doesn't answer: a menu and an order still answer within a second, and nothing is lost when it is back. (Tasks 1, 5)
3. An owner changes a price while a customer loads the menu: the old price may stay for at most the lifetime of the entry, and an order always takes the new price. (Task 2)
4. Two instances of the app run: each scheduled job runs once each time, and one email is sent. (Tasks 3, 5)
5. The scan was off for hours and finds 5,000 late orders: it works in small batches, and one order that fails doesn't stop the others. (Task 3)

## When an order ends by itself

| Order | For how long | Then |
|---|---|---|
| `pending_payment` | 15 minutes since it was placed | `cancelled`, dishes back |
| `paid` | 10 minutes since it was paid | `cancelled`, dishes and money back |
| `ready` without a driver | 30 minutes since it was ready | stays; admins get one email |

## Emails

| When | To | Says |
|---|---|---|
| The order is paid | customer | what they ordered and the total |
| The order is rejected | customer | the money is on its way back |
| The order ended by itself | customer | why, and that the money is on its way back if they paid |
| A ready order waits for a driver | every admin | which order and restaurant |
| Refunds were given up | every admin, once an hour until none is left | how many |

A customer who cancels an order gets no email: they see the answer at once.

## Tables

- **`orders`:** `driver_alert_at` timestamp, nullable: when admins were told. A partial index for the scan: `(status, status_changed_at)` where `status in ('pending_payment', 'paid')`. A new order's `status_changed_at` is when it was placed, so one column serves both rules. The scan for drivers uses `orders_available_idx`.

## Settings

| Name | Example | Meaning |
|---|---|---|
| `REDIS_URL` | `redis://localhost:6380` | Cache and queues |
| `JOBS` | `on` (default) or `off` | Runs jobs in this process. Off in tests, and later for an instance that only answers requests |
| `SMTP_URL` | `smtp://localhost:1025` | The mail server |
| `MAIL_FROM` | `Food Delivery <orders@example.com>` | The sender |

## Files

| File | Responsibility |
|---|---|
| `src/redis/redis.module.ts` | The connection for the queues and the cache store |
| `src/restaurants/menu-cache.ts` | The only code that reads, writes and forgets cached menus |
| `src/jobs/jobs.module.ts`, `schedule.processor.ts` | The `schedule` queue: which job runs how often |
| `src/orders/late-orders.service.ts` | Ends orders that waited too long |
| `src/notifications/{notifications.module,notifications.service,emails.handler,emails.processor}.ts` | Asks for an email, puts it in the queue, sends it |
| `src/notifications/mails/*.ts`, `templates/*.html` | One class and one template for each email |

Modules depend in one direction: `JobsModule` → `OrdersModule` → `RefundsModule`, `NotificationsModule`, `RestaurantsModule`.

---

### Task 1: Remember the menu

**Concepts:** what a cache is, cache-aside, hit and miss, time to live, what is worth caching, a cache that fails must not break the app.

**Files:**
- Create: `src/redis/redis.module.ts`, `src/restaurants/menu-cache.ts`, `test/support/redis.ts`
- Modify: `compose.yaml` (Redis with `noeviction`), `src/config/env.ts`, `src/app.module.ts`, `src/restaurants/{restaurants.module,restaurants.service}.ts`, `vitest.config.e2e.ts`, `.env.example`, the user's `.env` (append), `README.md`
- Test: `test/menu-cache.e2e-spec.ts`, `src/config/env.spec.ts`

**Interfaces:**
- Produces:
  - `MenuCache.get(restaurantId: number, load: () => Promise<Menu | null>): Promise<Menu | null>`: the entry, or `load()` and saves it for 60 s. A missing restaurant isn't saved.
  - `MenuCache.forget(restaurantId: number): Promise<void>`: never throws
  - Each call to Redis gets 200 ms. An error or a timeout counts as a miss and is logged as a warning.
  - Test helper `emptyRedis(): Promise<void>`, for database 1 only; `resetDb` callers that need it call it too

- [ ] **Step 1: Write the failing tests**

```ts
it('reads the menu from the database once, and then from the cache')
it('reads it again after 60 seconds')                    // checks the entry's time to live in Redis
it("doesn't remember a missing or pending restaurant")   // approve it: 200 at once
it("doesn't use the cache for the owner's own menu")
it('answers from the database when Redis is down')       // a REDIS_URL nobody listens on; under a second
it('answers from the database when Redis accepts the connection but never answers')
```

- [ ] **Step 2: Run** `npm run test:e2e`. Expected: the new tests FAIL.
- [ ] **Step 3: Implement.** Use `CACHE_MANAGER`, not `CacheInterceptor`: its key is the URL, which can't be forgotten by restaurant. Attach an `error` listener to the store.
- [ ] **Step 4: Run** `npm run test:e2e`. Expected: PASS.
- [ ] **Step 5: Commit** `feat: cache menus in Redis`

---

### Task 2: Forget the menu when it changes

**Concepts:** cache invalidation, why after the commit and not before, stale data and how long it may live, deleting instead of updating an entry.

**Files:**
- Modify: `src/restaurants/restaurants.service.ts`, `src/orders/orders.service.ts`
- Test: `test/menu-cache.e2e-spec.ts`

**Interfaces:**
- Consumes: `MenuCache.forget`.
- Produces: `forget` runs after the commit of: a new, changed or deleted dish; a changed or approved restaurant; a placed order; an order that gives its dishes back.

- [ ] **Step 1: Write the failing tests**

```ts
it('shows a new price at once, and a new or deleted dish')
it('shows the new name of a restaurant at once')
it('shows how many are left after an order, and after a cancel')
it('forgets nothing when the order fails')
it('forgets only the menu of that restaurant')
it('takes the new price for an order while the cache still has the old one')
it('places an order while Redis is down')
```

- [ ] **Step 2: Run** `npm run test:e2e`. Expected: the new tests FAIL.
- [ ] **Step 3: Implement.** Never inside the transaction: another request would read the old rows and save them again.
- [ ] **Step 4: Run** `npm run test:e2e`. Expected: PASS.
- [ ] **Step 5: Commit** `feat: forget a cached menu when it changes`

---

### Task 3: Orders nobody pays

**Concepts:** background jobs, cron against a queue, several instances, a scan against a delayed job, working in batches.

**Files:**
- Create: `src/jobs/{jobs.module,schedule.processor}.ts`, `src/orders/late-orders.service.ts`, a migration `late_orders`
- Modify: `src/orders/{order-actions,orders.service,orders.repository,orders.module}.ts`, `src/db/schema.ts`, `src/config/env.ts`, `src/app.module.ts`, `README.md`
- Test: `test/late-orders.e2e-spec.ts`, `test/jobs.e2e-spec.ts`

**Interfaces:**
- Produces:
  - `OrderAction` gains `expire` (`by: 'clock'`, from `pending_payment`, to `cancelled`, `givesBack: true`). `OrderScope` gains `{ by: 'clock'; before: Date }` (`status_changed_at` is at or before it), so the age is checked in the same `UPDATE`.
  - `LateOrdersService.cancelUnpaid(now?: Date): Promise<number>`: how many it cancelled. 100 ids at a time, each order in its own transaction; an error is logged and the next order goes on.
  - Queue `schedule` with the scheduler `late-orders`, every minute. `JOBS=off` starts no worker and no scheduler.

- [ ] **Step 1: Write the failing tests**

```ts
it('cancels an order that is unpaid for 15 minutes, and returns its dishes')
it('leaves an order of 14 minutes, and a paid one, alone')
it('refunds a payment that arrives after the order expired')
it('never keeps the money when paying and expiring at the same moment')   // 20 rounds
it('goes on with the next order when one fails')
it('cancels 250 late orders in one run')
it('cancels each order once when two runs overlap')
// jobs.e2e-spec.ts, with real workers
it('runs the job once for each tick when two instances of the app run')
it('keeps one schedule after the app starts twice')
it('starts no worker with JOBS=off')
```

- [ ] **Step 2: Run** `npm run test:e2e`. Expected: the new tests FAIL.
- [ ] **Step 3: Implement.** Use `perform`'s transaction for the change, so refunds and dishes follow the same rules as a cancel.
- [ ] **Step 4: Run** `npm run test:e2e`. Expected: PASS.
- [ ] **Step 5: Commit** `feat: cancel orders that stay unpaid`

---

### Task 4: Orders the restaurant ignores

**Concepts:** business timeouts, one rule table for people and the clock, races between a person and a job.

**Files:**
- Modify: `src/orders/{order-actions,late-orders.service}.ts`, `src/jobs/schedule.processor.ts`, `README.md`
- Test: `test/late-orders.e2e-spec.ts`

**Interfaces:**
- Produces: `OrderAction` gains `giveUp` (`by: 'clock'`, from `paid`, to `cancelled`, `givesBack: true`). `LateOrdersService.cancelUnanswered(now?: Date): Promise<number>`; `late-orders` runs both.

- [ ] **Step 1: Write the failing tests**

```ts
it('cancels and refunds an order the restaurant ignored for 10 minutes')
it('counts the 10 minutes from the payment, not from the order')
it('leaves an accepted order alone, however old')
it('lets only one win when the restaurant accepts at the same moment')    // 20 rounds
```

- [ ] **Step 2: Run** `npm run test:e2e`. Expected: the new tests FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm run test:e2e`. Expected: PASS.
- [ ] **Step 5: Commit** `feat: refund orders the restaurant ignores`

---

### Task 5: Emails for the customer

**Concepts:** why a request never waits for an email, producer, queue and worker, job retries and failed jobs, at-least-once, outbox and queue together.

**Files:**
- Create: `src/notifications/*` as in "Files", `test/support/mail.ts`
- Modify: `compose.yaml` (Mailpit), `src/config/env.ts`, `src/app.module.ts`, `src/orders/{orders.service,orders.module}.ts`, `nest-cli.json` (templates into `dist`), `.env.example`, the user's `.env` (append), `README.md`
- Test: `test/emails.e2e-spec.ts`

**Interfaces:**
- Produces:
  - `EmailJob = { kind: 'order-paid' | 'order-rejected' | 'order-expired' | 'order-unanswered'; orderId: number }`
  - `NotificationsService.email(tx: Tx, job: EmailJob): Promise<void>`: an outbox message `email.send`
  - `EmailsHandler`: adds the job to the queue `emails`, with the outbox message's id as `jobId`, so the same message makes one job
  - `EmailsProcessor`: 5 at a time, 10 attempts with growing waits; a permanent mail error fails at once (`UnrecoverableError`). Done jobs are kept 1 day, failed ones 14 days.
  - Test helper: `InMemoryMailTransport` in `createTestApp`

- [ ] **Step 1: Write the failing tests**

```ts
it('sends the customer one email after the order is paid')      // dishes, quantities, total in rupees
it('sends one when the restaurant rejects, and says the money comes back')
it('says why when the order ended by itself')
it('sends nothing when the customer cancels')
it('sends nothing when the transaction fails')
it('makes one job when the outbox sends the same message twice')
it('tries again when the mail server is down')
it('gives up at once when the address is refused')
it('keeps the message in the outbox while Redis is down, and sends it later')
it("shows a dish name with HTML as text")
```

- [ ] **Step 2: Run** `npm run test:e2e`. Expected: the new tests FAIL.
- [ ] **Step 3: Implement.** The queue's connection has no offline queue, so `add` fails at once when Redis is down, and the outbox tries again. The mailer's own retries are off: the queue does that.
- [ ] **Step 4: Run** `npm run test:e2e`. Expected: PASS.
- [ ] **Step 5: Commit** `feat: email customers about their orders`

---

### Task 6: Tell the admins, and clean up

**Concepts:** alerts a person can act on, alerting once, data retention, deleting in batches.

**Files:**
- Create: `src/jobs/cleanup.service.ts`
- Modify: `src/jobs/schedule.processor.ts`, `src/orders/late-orders.service.ts`, `src/notifications/*`, `src/payments/refunds.service.ts`, `src/common/idempotency.store.ts` (`prune`), `src/db/schema.ts` and the migration of Task 3 or a new one, `README.md`
- Test: `test/late-orders.e2e-spec.ts`, `test/jobs.e2e-spec.ts`, `test/emails.e2e-spec.ts`

**Interfaces:**
- Produces:
  - `EmailJob` gains `{ kind: 'no-driver'; orderId }` and `{ kind: 'failed-refunds' }`. Each is one email addressed to all admins, so a retry can't reach only some of them twice
  - `LateOrdersService.reportUnclaimed(now?: Date): Promise<number>`: sets `driver_alert_at` and asks for the email in one transaction
  - Schedulers `failed-refunds` (hourly) and `cleanup` (hourly). `CleanupService.run()` deletes expired idempotency keys and inbox ids older than 30 days, 1,000 rows at a time

- [ ] **Step 1: Write the failing tests**

```ts
it('emails every admin once about an order without a driver for 30 minutes')
it('leaves the order ready, so a driver can still claim it')
it('emails admins when a refund was given up, and nothing when there is none')
it('deletes expired idempotency keys and old message ids, and keeps the others')
it('still refuses a repeated webhook after the cleanup')
```

- [ ] **Step 2: Run** `npm run test:e2e`. Expected: the new tests FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm run test:e2e`. Expected: PASS.
- [ ] **Step 5: Commit** `feat: alert admins and delete old records`

---

### Task 7: README and final check

**Files:**
- Modify: `src/db/seed.ts` (forgets cached menus and waiting emails, because ids start again from 1), `README.md`
- Test: `test/seed.e2e-spec.ts`

- [ ] **Step 1: Write the failing test** `it('empties the cache and the emails queue')`, then implement. The seed only touches a local Redis, checked like the database.
- [ ] **Step 2: Update `README.md`:** Redis and Mailpit in the setup, the new settings, when orders end by themselves, how to see the emails and the cache, what happens without Redis.
- [ ] **Step 3: Verify** in parallel: `npx tsc --noEmit`, `npm run lint`, `npm test`, `npm run test:e2e`, `npm run build`. All pass.
- [ ] **Step 4: Demo** on the seeded test database with two instances of the app: a menu from the cache, a paid order with its email in Mailpit, an expired order. Then stop Redis, place an order, start Redis, and see the email arrive.
- [ ] **Step 5: Commit** `docs: describe the cache and the background jobs`

---

## Lesson after each task

Each task ends with a picture and example, small code, a short interview answer, then one question. Wait for the owner before the next task.

| Task | Show | Ask |
|---|---|---|
| 1 | The kitchen's menu board: ask the cook once, not for each customer | Why not cache a customer's orders? |
| 2 | Delete before the commit against after it, step by step | Why delete the entry instead of writing the new menu into it? |
| 3 | Three instances, one alarm clock | Why isn't `@Cron()` enough with three instances? |
| 4 | The restaurant presses "accept" in the same second as the job | Who wins, and what makes sure of it? |
| 5 | A waiter with a tray of letters: request, outbox, queue, worker | Why both an outbox and a queue? |
| 6 | One useful alert against a hundred | What belongs in an alert? |
| 7 | One order's whole life, with every job that watches it | What breaks when Redis is empty, and what doesn't? |
