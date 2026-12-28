# Food delivery backend: design

Status: waiting for approval

## Why

The owner of this repo wants to master backend development with NestJS: databases, security, AWS, Firebase and the rest. Claude writes the code; the owner learns the concepts. The app is the vehicle, understanding is the result.

## Goals

- One realistic backend where every concept is there because a feature needs it.
- After each phase the app runs, and the owner can explain what was added and why.
- Everything runs on a laptop until the last phase.

## Non-goals

- A web or mobile frontend. API docs (Swagger) and `curl` are the interface; a tiny test page is allowed for WebSockets and push.
- Real money, live maps, route optimisation, coupons, ratings.
- Microservices. Phase 8 discusses when to split, without splitting.

It has failed if the code works but the owner can't explain it, or if a technology is added only to tick a box.

## Approaches considered

| Approach | Trade-off |
|---|---|
| **Food delivery, one app with clean modules (picked)** | Covers the most concepts; needs discipline to keep each part small |
| Online store | Good for transactions and payments; little real-time |
| Team task manager | Good for roles and real-time; little need for transactions or queues |

The owner picked food delivery. One app instead of microservices was Claude's recommendation.

## Users

| Role | Can do |
|---|---|
| Customer | Browse, order, pay, cancel before the restaurant accepts, track own orders |
| Restaurant owner | Manage own restaurant and menu, accept or reject orders, mark them ready |
| Driver | See ready orders, claim one, mark it picked up and delivered |
| Admin | Approve restaurants, view all orders |

Public sign-up creates customers, restaurant owners or drivers. Never admins: those come from a seed script.

## Order rules

```
pending_payment → paid → accepted → ready → picked_up → delivered
       │            │
       └→ cancelled ├→ cancelled (customer)
                    └→ rejected  (restaurant)
```

- Only the arrows above are allowed; anything else answers 409.
- An order belongs to one restaurant and stores each dish's name and price at the time of ordering, so later menu changes don't alter it.
- A dish can have a limited quantity. Two customers can't both buy the last one. Cancelled, rejected and expired orders return the quantity.
- Unpaid orders are cancelled by a background job after 15 minutes. A payment that arrives after that is refunded.
- Cancelling or rejecting a paid order triggers a refund.
- One order has at most one driver, even if two claim it at the same moment. A driver has at most one active order.
- Money is stored as whole paise (integers), never decimals. Currency is INR.

## Modules

```
src/
  auth/           sign-up, login, tokens
  users/          accounts and roles
  restaurants/    restaurants, menus, photos
  orders/         placing orders, status rules
  payments/       payment provider, webhooks, refunds
  deliveries/     drivers claiming and delivering
  notifications/  email, push, live updates
```

Controllers handle HTTP, services hold rules, repositories hold queries. A module uses another module's exported service, or reacts to its events.

## Phases

Each phase gets its own short plan, and ends with a demo and understanding questions.

| # | We build | Concepts |
|---|---|---|
| 1 | PostgreSQL in Docker; users, restaurants, menus; config | SQL vs NoSQL, relations, migrations, indexes, pagination, environment config |
| 2 | Sign-up, login, roles | Password hashing, JWT, refresh tokens, 401 vs 403, ownership checks, rate limiting |
| 3 | Orders and status rules | Transactions, race conditions, locking, state machines |
| 4 | Payments | Webhooks, signatures, idempotency, retries, refunds |
| 5 | Redis cache, queues, scheduled jobs | Caching and invalidation, background work, failure handling |
| 6 | Live order status, push, photos | WebSockets, Firebase FCM, file storage |
| 7 | Production readiness | Logs, monitoring, health checks, graceful shutdown, API docs |
| 8 | Docker image, CI/CD, AWS | Containers, pipelines, managed database, S3, secrets, cost; when to split into microservices |

Tests are written in every phase, not left to the end.

## Technical choices

These are Claude's calls and can be changed.

- **PostgreSQL + `@nestjs/drizzle`.** The data is strongly related. Drizzle stays close to SQL, so SQL is learned instead of hidden.
- **`@nestjs/authentication` and `@nestjs/authorization`** for login and permissions, instead of hand-written security. The concepts are explained; the risky code isn't reinvented.
- **Zod** for validation, as already set up.
- **A small fake payment provider** that runs locally and sends signed webhooks, behind an interface. No account needed, and we can force failures and duplicates. Razorpay or Stripe test mode can replace it later.
- **Redis + `@nestjs/bullmq`** for queues; Redis also backs the cache.
- **`@nestjs/storage`** for photos: local disk first, S3 in phase 8.
- **Firebase only for push (FCM).** Login stays in the app, because learning auth is a goal. Firebase Auth and Firestore are compared in phases 1 and 2.
- **NestJS Observe** for monitoring, already installed.
- **Tests:** unit tests for rules, end-to-end tests against a real PostgreSQL for transactions and permissions.

The warm-up code (`notes`, `greet`) was removed before phase 1. The global validation pipe stays.

## Constraints

- AWS and Firebase need the owner's accounts. Claude asks before creating anything there, states the expected cost first, and gives teardown steps.
- Secrets live in `.env`, never in git. `.env.example` lists the names.

## Left to the builder

Table columns, endpoint paths, token lifetimes, cache durations, and which AWS service runs the container (decided in phase 8 on cost and simplicity).
