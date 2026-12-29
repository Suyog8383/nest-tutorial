# Phase 3: Orders and Status Rules Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Customers place orders, restaurants accept or reject them, and drivers deliver them, with no overselling and no impossible status changes, even when requests arrive at the same moment.

**Architecture:** Placing an order is one transaction: it locks the dishes, takes the stock and saves the order. One table of rules says which action moves an order from which status to which. Every status change is one conditional `UPDATE`, so of two competing requests only one wins.

**Tech Stack:** NestJS 12, Drizzle, PostgreSQL 17, Zod, Vitest, Supertest, `@nestjs/swagger`

**Spec:** `docs/superpowers/specs/2026-12-28-food-delivery-design.md` (sections "Order rules" and "Users")

## Scope decisions

- **No payments yet (phase 4).** An order starts as `pending_payment`. Until phase 4, an admin marks it paid with `POST /admin/orders/:id/mark-paid`. Phase 4 removes that endpoint and uses the payment provider instead. Refunds also start in phase 4: here, cancelling or rejecting only changes the status and returns the stock.
- **No timers yet (phase 5).** Cancelling after 15 or 10 minutes and the 30-minute driver alert need scheduled jobs. This phase stores `status_changed_at`, which those jobs will read.
- **API docs come first** instead of in phase 7, so every new endpoint can be tried in the browser.
- **Delivery address:** the spec doesn't mention one, but a driver can't deliver without it. An order takes one text field. Only the customer, the admin and the driver who claimed the order see it.
- **Claiming doesn't change the status.** The order stays `ready` with a driver on it, because the spec has no "claimed" status. A driver can't give an order back in this phase.
- **Sending the same order twice creates two orders.** Idempotency keys are a phase 4 topic.
- Leftovers from phase 2, fixed in Task 8: the README's description of the login limits, and tests for refresh token lifetimes and for the IP part of the account limit.

## Global Constraints

- Everything in the phase 1 and 2 constraints still applies: whole paise, strict bodies, `textSchema` for text input, 404 for somebody else's data, roles read on every request, PostgreSQL on port 5433 only, never print or overwrite `.env` values, no secrets or real addresses in tests, never commit on `main`.
- Allowed status changes are exactly the spec's arrows. Anything else answers 409.
- Order items keep the dish's name and price from the moment of ordering.
- `quantity` on a dish: `null` means unlimited, otherwise 0 or more. The database enforces "never below 0".
- Totals use `bigint`: 50 lines × 20 pieces × ₹1,00,000 does not fit in `integer`.
- Inside a transaction, every query uses the transaction (`tx`), never `this.db`. No network calls inside a transaction.
- Rows are always locked in id order.
- Work on `feature/phase-3-orders`.

## Review Focus

1. Ten customers order the last three pieces at the same moment: three get 201, seven get 409, the quantity is 0, never a 500. (Task 4)
2. Two orders list the same dishes in opposite order at the same moment: both finish, no deadlock. (Task 4)
3. A customer cancels while the restaurant accepts: exactly one succeeds, and stock returns only if the cancel won. (Task 6)
4. Two drivers claim one order, or one driver claims two orders, at the same moment: exactly one claim succeeds. (Task 7)
5. A dish is deleted, renamed or repriced after it was ordered: the order still shows the old name and price, and cancelling it doesn't fail. (Tasks 3, 5)

## The rules

`src/orders/order-actions.ts` holds this table as data. It is the only place that knows it.

| Action | By | From | To | Returns stock |
|---|---|---|---|---|
| `markPaid` | admin | `pending_payment` | `paid` | no |
| `cancel` | customer | `pending_payment`, `paid` | `cancelled` | yes |
| `accept` | owner | `paid` | `accepted` | no |
| `reject` | owner | `paid` | `rejected` | yes |
| `markReady` | owner | `accepted` | `ready` | no |
| `pickUp` | driver | `ready` | `picked_up` | no |
| `deliver` | driver | `picked_up` | `delivered` | no |

## Endpoints

| Endpoint | Who | Success |
|---|---|---|
| `POST /orders` | customer | 201, the order |
| `GET /orders`, `GET /orders/:id` | customer | 200, own orders, newest first |
| `POST /orders/:id/cancel` | customer | 200 |
| `GET /restaurants/:id/orders?status=paid` | owner | 200, a page |
| `POST /restaurants/:id/orders/:orderId/{accept,reject,ready}` | owner | 200 |
| `GET /deliveries/available` | driver | 200, ready orders without a driver |
| `POST /deliveries/:orderId/{claim,pick-up,deliver}` | driver | 200 |
| `GET /me/deliveries` | driver | 200, own deliveries, newest first |
| `GET /admin/orders?status=` | admin | 200, a page |
| `POST /admin/orders/:id/mark-paid` | admin | 200, until phase 4 |

All lists are pages with `after` and `limit`, like phase 1. Newest-first lists return ids below `after`.

## Tables

**`dishes`** gains `quantity` integer, nullable, check `>= 0`.

**`orders`:** `id`, `customer_id` → users (restrict), `restaurant_id` → restaurants (restrict), `driver_id` → users (restrict, nullable), `status` enum with the spec's eight values, default `pending_payment`, `total_paise` bigint check `> 0`, `delivery_address`, `created_at`, `status_changed_at`.
Indexes: `(customer_id, id)`, `(restaurant_id, status, id)`, `(driver_id, id)`; unique `orders_one_active_per_driver` on `driver_id` where status is `ready` or `picked_up`.

**`order_items`:** `id`, `order_id` → orders (cascade), `dish_id` → dishes (set null), `name`, `price_paise`, `quantity` check `> 0`, `took_stock` boolean. Indexes on `order_id` and `dish_id`. `took_stock` is true when the dish was limited at that moment, so cancelling returns only what was really taken.

## Files

| File | Responsibility |
|---|---|
| `src/common/page.ts` | `idSchema`, `pageSchema`, `Page<T>`, `toPage` (moved out of `restaurants/`) |
| `src/db/transaction.ts` | The `Tx` type |
| `src/restaurants/stock.service.ts` | Takes and returns dish quantities, inside the caller's transaction |
| `src/orders/order-actions.ts` | The rules table |
| `src/orders/orders.{module,service,repository,schemas}.ts` | Placing, reading and changing orders |
| `src/orders/order.policy.ts` | Which role may do what |
| `src/orders/{customer,restaurant,admin}-orders.controller.ts` | One controller per role |
| `src/deliveries/deliveries.{module,controller,service,repository}.ts` | Claiming and delivering |

---

### Task 1: API docs with Swagger

**Concepts:** OpenAPI, one source for validation and docs, why docs are switched off in production.

**Files:**
- Create: `src/config/api-docs.ts`
- Modify: `src/main.ts`, `src/config/env.ts`, `.env.example`, `README.md`, all controllers, `src/users/user.ts`, `src/restaurants/*`
- Test: `test/api-docs.e2e-spec.ts`, `src/config/env.spec.ts`

**Interfaces:**
- Produces:
  - `setupApiDocs(app: INestApplication): void`: the page on `/docs`, the document on `/docs-json`
  - Setting `API_DOCS`: `true` or `false`, default `false`. `main.ts` calls `setupApiDocs` only when it is true.
  - Response bodies become Zod schemas with the type inferred from them (`userSchema`, `restaurantSummarySchema`, `ownedRestaurantSchema`, `dishSchema`, `menuSchema`), and each route names its own. Later tasks do the same.

- [ ] **Step 1: Install** `npm i @nestjs/swagger`
- [ ] **Step 2: Write the failing tests**

```ts
it('lists every endpoint of the app')                       // compared with the README's table
it('describes the sign-up body from its validation rules')  // password minLength 12; role without admin
it('marks exactly the public endpoints as open')            // all others need the bearer token
it('describes the answer of every endpoint that has one')
it('serves the page on /docs')
// env.spec.ts
it('keeps the API docs off unless API_DOCS is "true"')      // left out, "false"; "yes" stops the startup
```

- [ ] **Step 3: Run** `npm test` and `npm run test:e2e`. Expected: the new tests FAIL.
- [ ] **Step 4: Implement.** Append `API_DOCS=true` to `.env` only if the name is missing.
- [ ] **Step 5: Run** both. Expected: PASS. Start the app with and without `API_DOCS`: `/docs` answers 200, then 404.
- [ ] **Step 6: Try it in the browser:** log in on the page, authorize, call `GET /me`.
- [ ] **Step 7: Commit** `feat: add API docs with Swagger`

---

### Task 2: Dishes with a limited quantity

**Concepts:** `NULL` meaning "no limit", check constraints as a safety net, adding a column without breaking the old version.

**Files:**
- Create: `src/common/page.ts`, a migration `dish_quantity`
- Modify: `src/db/schema.ts`, `src/restaurants/*`, `src/db/seed.ts`
- Test: `test/owner-restaurants.e2e-spec.ts`, `test/restaurants.e2e-spec.ts`, `test/schema.e2e-spec.ts`

**Interfaces:**
- Produces: `Dish` gains `quantity: number | null`. Dish bodies accept `quantity`: integer 0 to 10,000, or `null`. `src/common/page.ts` exports `idSchema`, `pageSchema`, `type PageQuery`, `type Page<T>`, `toPage(rows, limit)`.

- [ ] **Step 1: Move** the page helpers to `src/common/page.ts`. Run `npm run test:e2e`. Expected: PASS, nothing changed.
- [ ] **Step 2: Write the failing tests**

```ts
it('adds a dish with a quantity, unlimited when left out') // quantity: 5; left out → null
it('changes a quantity, and removes the limit with null')
it.each([-1, 1.5, 10_001, '5'])('answers 400 for quantity %s')
it('shows the quantity in the public menu')
it('refuses a quantity below 0 in the database')            // 23514
```

- [ ] **Step 3: Run** `npm run test:e2e`. Expected: the new tests FAIL.
- [ ] **Step 4: Implement.** The seed gives `Mango Kulfi` `quantity: 0` and `Veg Biryani` `quantity: 20`.
- [ ] **Step 5: Run** `npm run test:e2e`. Expected: PASS.
- [ ] **Step 6: Commit** `feat: let dishes have a limited quantity`

---

### Task 3: Place an order

**Concepts:** transactions (all or nothing), rollback, storing a snapshot, never trusting a price from the client.

**Files:**
- Create: `src/db/transaction.ts`, `src/restaurants/stock.service.ts`, `src/orders/{orders.module,orders.service,orders.repository,orders.schemas,order.policy,customer-orders.controller}.ts`, a migration `orders`
- Modify: `src/db/schema.ts`, `src/app.module.ts`, `src/restaurants/restaurants.module.ts`, `src/db/seed.ts`, `test/support/db.ts`
- Test: `test/customer-orders.e2e-spec.ts`

**Interfaces:**
- Consumes: `src/common/page.ts`, `Dish.quantity`.
- Produces:
  - `type Tx`: the argument of `NodePgDatabase['transaction']`'s callback
  - `StockService.take(tx: Tx, restaurantId: number, lines: OrderLine[]): Promise<TakenLine[]>`, with `OrderLine = { dishId: number; quantity: number }` and `TakenLine = OrderLine & { name: string; pricePaise: number; tookStock: boolean }`. Throws 404 or 409.
  - `type Order = { id; restaurant: { id; name }; status: OrderStatus; items: { dishId: number | null; name; pricePaise; quantity }[]; totalPaise; deliveryAddress; createdAt }`
  - `OrderPolicy.order(user)`: role `customer`
  - Body: `{ restaurantId, items: { dishId, quantity: 1..20 }[] (1 to 50, no dish twice), deliveryAddress: textSchema(300) }`
  - Test helper `addOrder(db, { customerId, restaurantId, status?, driverId?, items? }): Promise<number>`

This task reads the quantity without a lock. Task 4 shows what goes wrong and fixes it.

- [ ] **Step 1: Write the failing tests**

```ts
it('places an order with the total and prices from the database') // 201, pending_payment
it('takes the quantity of limited dishes and leaves unlimited ones')
it('changes nothing when one dish of the order is sold out')      // 409; no order, first dish's quantity unchanged
it('keeps the old name and price after the dish is renamed, repriced or deleted')
it('handles a total above 2,147,483,647 paise')
it('answers 404 for a pending or missing restaurant')
it('answers 404 for a dish of another restaurant')
it('answers 409 for a dish that is not available')
it('lists only my orders, newest first, page by page')
it('answers the same 404 for somebody else\'s order and a missing one')
it.each(['restaurant_owner', 'driver', 'admin'])('answers 403 for role %s')
it.each([/* no items, 51 items, quantity 0, 21 and 1.5, one dish twice, no address, a price, a status */])('answers 400 for %s')
```

- [ ] **Step 2: Run** `npm run test:e2e`. Expected: the new tests FAIL.
- [ ] **Step 3: Implement.** `OrdersService.place` opens the transaction, calls `StockService.take`, then saves the order and its items. A page of orders loads its items with one extra query, not one per order.
- [ ] **Step 4: Run** `npm run test:e2e`. Expected: PASS.
- [ ] **Step 5: Commit** `feat: let customers place orders`

---

### Task 4: The last biryani

**Concepts:** race conditions in "read, then write", row locks (`SELECT … FOR UPDATE`), pessimistic vs optimistic locking, deadlocks and lock order.

**Files:**
- Modify: `src/restaurants/stock.service.ts`
- Test: `test/order-races.e2e-spec.ts`

**Interfaces:**
- Consumes: `StockService.take` from Task 3; its signature doesn't change.

- [ ] **Step 1: Write the failing tests**

```ts
it('sells the last 3 pieces to exactly 3 of 10 customers at once') // 3×201, 7×409, quantity 0, 3 orders
it('finishes orders that list the same dishes in opposite order')  // 20 at once, all 201, quantities exact
it('uses the new price when the owner changes it at the same time') // item price × quantity always equals the total
```

- [ ] **Step 2: Run** the file. Expected: the first test FAILS with 500s, because the check constraint stops the oversell but nothing turns it into a 409. Keep the output for the lesson.
- [ ] **Step 3: Implement.** Select the dishes `ORDER BY id FOR UPDATE` before checking them.
- [ ] **Step 4: Prove the lock order matters.** Temporarily lock in the order the customer sent. Expected: the second test FAILS with a deadlock (`40P01`). Restore.
- [ ] **Step 5: Run** the file 5 times, then `npm run test:e2e`. Expected: PASS every time.
- [ ] **Step 6: Commit** `fix: never sell the same dish twice`

---

### Task 5: Status rules, paying and cancelling

**Concepts:** state machines, rules as data, a conditional `UPDATE` (optimistic locking), 404 vs 409.

**Files:**
- Create: `src/orders/order-actions.ts`, `src/orders/admin-orders.controller.ts`
- Modify: `src/orders/{orders.module,orders.service,orders.repository,order.policy,customer-orders.controller}.ts`, `src/restaurants/stock.service.ts`
- Test: `src/orders/order-actions.spec.ts`, `test/order-status.e2e-spec.ts`

**Interfaces:**
- Consumes: `Order`, `Tx`, `addOrder` from Task 3.
- Produces:
  - `ORDER_ACTIONS: Record<OrderAction, { by; from: OrderStatus[]; to: OrderStatus; returnsStock: boolean }>`, the table above
  - `type OrderScope = { by: 'customer'; userId } | { by: 'owner'; userId; restaurantId } | { by: 'driver'; userId } | { by: 'admin' }`
  - `OrdersService.perform(action: OrderAction, orderId: number, scope: OrderScope): Promise<Order>`: 404 when the order isn't in the scope, 409 when the status doesn't allow it. An action whose `by` differs from the scope's is a programming error and throws.
  - `StockService.giveBack(tx: Tx, orderId: number): Promise<void>`
  - `OrderPolicy.manageAll(user)`: role `admin`

- [ ] **Step 1: Write the failing tests**

```ts
// order-actions.spec.ts
it('allows exactly the changes in the design')   // all 8 × 8 pairs, compared with the spec's arrows
it('never leaves cancelled, rejected or delivered')
// order-status.e2e-spec.ts
it('goes from pending_payment to paid, and records when')      // status_changed_at moves
it('cancels an unpaid and a paid order, and returns the stock')
it.each(['accepted', 'ready', 'picked_up', 'delivered', 'cancelled', 'rejected'])('answers 409 when cancelling a %s order')
it('returns stock once when cancelled twice at the same moment') // 200 and 409
it('returns nothing to a dish that was unlimited when ordered')
it('cancels an order whose dish was deleted')
it('answers 404 when cancelling somebody else\'s order')
it.each(['customer', 'restaurant_owner', 'driver'])('answers 403 for role %s') // mark-paid
```

- [ ] **Step 2: Run** `npm test` and `npm run test:e2e`. Expected: the new tests FAIL.
- [ ] **Step 3: Implement.** One `UPDATE … WHERE id AND scope AND status IN (from) RETURNING`. When no row changed, read the order in the same scope to choose between 404 and 409. Status and stock change in one transaction; stock rows are locked in id order.
- [ ] **Step 4: Run** both. Expected: PASS.
- [ ] **Step 5: Commit** `feat: add order status rules, mark paid and cancel`

---

### Task 6: The restaurant handles orders

**Concepts:** two users changing one row at the same moment, showing each role only what it needs.

**Files:**
- Create: `src/orders/restaurant-orders.controller.ts`
- Modify: `src/orders/{orders.module,orders.service,orders.repository,orders.schemas,order.policy}.ts`
- Test: `test/restaurant-orders.e2e-spec.ts`

**Interfaces:**
- Consumes: `OrdersService.perform`, `OrderScope`.
- Produces: `OrderPolicy.handle(user)`: role `restaurant_owner`. `RestaurantOrder = Omit<Order, 'deliveryAddress'>`. The list takes any status except `pending_payment`, default `paid`, oldest first.

- [ ] **Step 1: Write the failing tests**

```ts
it('lists the paid orders of my restaurant, oldest first, without the address')
it('accepts an order and marks it ready')
it('rejects an order and returns the stock')
it('answers 409 for a change the rules do not allow')            // ready before accept; accept twice
it('lets only one of cancel and accept win')                     // 20 rounds; stock returned only if cancelled
it('answers 404 for another owner\'s restaurant, and for another restaurant\'s order under mine')
it('answers 400 when listing pending_payment orders')
it.each(['customer', 'driver', 'admin'])('answers 403 for role %s')
```

- [ ] **Step 2: Run** `npm run test:e2e`. Expected: the new tests FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm run test:e2e`. Expected: PASS.
- [ ] **Step 5: Commit** `feat: let restaurants accept, reject and finish orders`

---

### Task 7: Drivers claim and deliver

**Concepts:** claiming work safely, a partial unique index as a business rule, letting the database decide.

**Files:**
- Create: `src/deliveries/deliveries.{module,controller,service,repository}.ts`, `src/deliveries/delivery.policy.ts`
- Modify: `src/app.module.ts`, `src/db/unique-violation.ts`, `src/orders/orders.module.ts`
- Test: `test/deliveries.e2e-spec.ts`

**Interfaces:**
- Consumes: `OrdersService.perform`.
- Produces: `DeliveryPolicy.deliver(user)`: role `driver`. `isUniqueViolation(error, constraint?: string)`. An available order is `{ id, restaurant: { id, name, city }, readySince }`, without the address.

- [ ] **Step 1: Write the failing tests**

```ts
it('lists ready orders without a driver, longest waiting first, without the address')
it('claims, picks up and delivers an order')                  // the address is visible after claiming
it('gives one order to exactly one of 10 drivers at once')    // 1×200, 9×409
it('lets a driver hold one active order')                     // two claims at once: 200 and 409
it('lets a driver claim again after delivering')
it('gives the same 409 for an order that is taken, not ready or missing')
it('answers 404 when picking up another driver\'s order')
it('answers 409 when delivering before picking up')
it.each(['customer', 'restaurant_owner', 'admin'])('answers 403 for role %s')
```

- [ ] **Step 2: Run** `npm run test:e2e`. Expected: the new tests FAIL.
- [ ] **Step 3: Implement.** Claiming is one `UPDATE … WHERE status = 'ready' AND driver_id IS NULL`. The unique index `orders_one_active_per_driver` refuses a second active order; that error becomes a 409 that says to finish the current delivery first.
- [ ] **Step 4: Run** `npm run test:e2e`. Expected: PASS.
- [ ] **Step 5: Commit** `feat: let drivers claim and deliver orders`

---

### Task 8: Admin view, leftovers and final check

**Files:**
- Modify: `src/orders/{admin-orders.controller,orders.service,orders.repository,orders.schemas}.ts`, `src/db/seed.ts`, `README.md`
- Test: `test/order-status.e2e-spec.ts`, `test/auth.e2e-spec.ts`, `src/config/throttling.spec.ts`

- [ ] **Step 1: Write the failing test** `it('lists all orders for an admin, by status when asked')`, then implement `GET /admin/orders`.
- [ ] **Step 2: Add the tests phase 2 left out:** a refresh token expires after 14 days and its login after 90; the account limit counts two IP addresses apart. Expected: they pass at once. Prove each by changing the setting and watching it fail.
- [ ] **Step 3: Seed** one order in each of `paid`, `accepted` and `ready`.
- [ ] **Step 4: Update `README.md`:** the endpoints, the order diagram, an order walk-through, and the full login limits (per email and IP address, successful logins count, sign-up and general limits).
- [ ] **Step 5: Verify** in parallel: `npx tsc --noEmit`, `npm run lint`, `npm test`, `npm run test:e2e`, `npm run build`. All pass.
- [ ] **Step 6: Demo** on seeded data: a customer orders, the admin marks it paid, the owner accepts it and marks it ready, a driver claims, picks up and delivers it. Then two customers order the last piece at the same moment.
- [ ] **Step 7: Commit** `docs: describe orders and deliveries`

---

## Lesson after each task

Each task ends with a picture and example, small code, a short interview answer, then one question. Wait for the owner before the next task.

| Task | Show | Ask |
|---|---|---|
| 1 | The same endpoint in code, in Swagger and in `curl` | Why keep the API docs switched off in production? |
| 2 | Three dishes: no limit, 5 left, 0 left | Why does the database check "not below 0" if our code already does? |
| 3 | An order that fails halfway, with and without a transaction | Why copy the price into the order? |
| 4 | Ten customers and three biryanis, before and after the lock | Why lock the dishes in id order? |
| 5 | The order's path as a map with one-way streets | When do we answer 404, and when 409? |
| 6 | Cancel and accept arriving together | Why is one conditional UPDATE enough here, without a lock first? |
| 7 | Ten drivers, one order | How does an index stop a driver from taking two orders? |
| 8 | One order's whole life, by role | What does ACID mean, with an example from our app? |
