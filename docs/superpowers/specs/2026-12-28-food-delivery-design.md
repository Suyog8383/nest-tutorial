# Food delivery backend: design

Status: approved 2026-12-28. Changed 2026-12-29: API docs moved from phase 7 to phase 3; phase 8 ends with one real AWS deployment.

## Why

The owner of this repo wants to master backend development with NestJS: databases, security, AWS, Firebase and the rest. Claude writes the code; the owner learns the concepts. The app is the vehicle, understanding is the result.

## Goals

- One realistic backend where every concept is there because a feature needs it.
- After each phase the app runs, and the owner can explain what was added and why.
- Everything runs on a laptop, including the AWS deployment (through Floci). The one exception is a short deployment to real AWS at the end of phase 8.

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
       └→ cancelled ├→ cancelled (customer, or no answer in 10 minutes)
                    └→ rejected  (restaurant)
```

- Only the arrows above are allowed; anything else answers 409.
- An order belongs to one restaurant and stores each dish's name and price at the time of ordering, so later menu changes don't alter it.
- A dish can have a limited quantity. Two customers can't both buy the last one. Cancelled, rejected and expired orders return the quantity.
- Unpaid orders are cancelled by a background job after 15 minutes. A payment that arrives after that is refunded.
- Cancelling or rejecting a paid order triggers a refund.
- If the restaurant doesn't answer a paid order in 10 minutes, it is cancelled and refunded.
- If no driver claims a ready order in 30 minutes, the admin is alerted; the order isn't cancelled, because the food is cooked.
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
| 1 | PostgreSQL in Docker; users, restaurants, menus; config | SQL vs NoSQL, relations, migrations, indexes, pagination, config per environment |
| 2 | Sign-up, login, roles | Password hashing, JWT, refresh tokens, 401 vs 403, ownership checks, rate limiting |
| 3 | API docs (Swagger); orders and status rules | OpenAPI, transactions, race conditions, locking, state machines |
| 4 | Payments | Webhooks, signatures, idempotency, retries, refunds |
| 5 | Redis cache, queues, scheduled jobs | Caching and invalidation, background work, failure handling |
| 6 | Live order status, push, photos | WebSockets, Firebase FCM, file storage |
| 7 | Production readiness | Logs, monitoring, health checks, graceful shutdown |
| 8 | Docker image, Terraform, CI/CD, the four environments on Floci, then one on real AWS | Containers, infrastructure as code, promoting a release, rollback, managed database, secrets, AWS cost; when to split into microservices |

Tests are written in every phase, not left to the end.

## Environments

| Environment | Purpose | Data | Who deploys |
|---|---|---|---|
| dev | Building features | Fake seed data, reset any time | Developer, any time |
| qa | Testing finished features | Fixed test data | After a merge to `main` |
| stage | Final rehearsal, same setup as prod | Prod-like, never real customer data | After QA passes |
| prod | Real users | Real data, backed up | Only after manual approval |

Rules:

- **Build once, promote the same image.** The exact image tested in qa and stage goes to prod. Only configuration differs.
- **Configuration comes from the environment**, and is validated at startup: a missing or invalid value stops the app with a clear message.
- `APP_ENV` is `dev`, `qa`, `stage` or `prod`. `NODE_ENV` is separate: it is `production` in every deployed environment, because libraries read it to choose their optimised behaviour. Code doesn't branch on the environment name; it reads a specific setting instead.
- **Nothing is shared** between environments: each has its own database, Redis, bucket and secrets.
- Secrets live in `.env` for local development and in AWS Secrets Manager (on Floci) when deployed. Only `.env.example` is in git.
- Database migrations run as their own step before the new version starts, and must work with the old version too, so a rollback is possible.

## Deployment on Floci

[Floci](https://floci.io) is a free, open-source emulator of AWS that runs in Docker on the laptop (port 4566). The AWS CLI and Terraform talk to it as they would to AWS.

It is not hosting. Nothing deployed there is reachable from the internet, and "prod" is a rehearsal, not a live site. The real AWS deployment at the end of phase 8 is.

```
Docker image → ECR → ECS (the app) → RDS (PostgreSQL)
                                   → ElastiCache (Redis)
                                   → S3 (photos), Secrets Manager
```

- One Terraform module, with one small settings file and separate state per environment.
- Each environment gets its own Floci instance and port, standing in for a separate AWS account. They don't all need to run at once.
- GitHub Actions can't reach the laptop. The pipeline runs tests, builds the image, and tries a full deployment against a temporary Floci inside the job. Deploying to the laptop's environments is a script using the same Terraform.
- ECS and RDS on Floci start real containers, which needs access to the Docker socket. That gives Floci full control of Docker on the laptop, so its ports are bound to `127.0.0.1` only and its image version is pinned.
- An emulator isn't identical to AWS: permissions, networking, performance and cost need real AWS to verify. Phase 8 lists these differences. Before phase 8 is planned, a small trial confirms that Floci runs the ECS, RDS and ElastiCache features we need; if one doesn't work, the plan says what replaces it.

## Technical choices

These are Claude's calls and can be changed.

- **PostgreSQL + `@nestjs/drizzle`.** The data is strongly related. Drizzle stays close to SQL, so SQL is learned instead of hidden.
- **`@nestjs/authentication` and `@nestjs/authorization`** for login and permissions, instead of hand-written security. The concepts are explained; the risky code isn't reinvented.
- **Zod** for validation, as already set up.
- **A small fake payment provider** that runs locally and sends signed webhooks, behind an interface. No account needed, and we can force failures and duplicates. Razorpay or Stripe test mode can replace it later.
- **Redis + `@nestjs/bullmq`** for queues; Redis also backs the cache.
- **`@nestjs/storage`** for photos, using S3 on Floci from phase 6.
- **Terraform** describes the AWS resources, so every environment is built from the same files.
- **Firebase only for push (FCM).** Login stays in the app, because learning auth is a goal. Firebase Auth and Firestore are compared in phases 1 and 2.
- **NestJS Observe** for monitoring, already installed.
- **Tests:** unit tests for rules, end-to-end tests against a real PostgreSQL for transactions and permissions.

The warm-up code (`notes`, `greet`) was removed before phase 1. The global validation pipe stays.

## Constraints

- Firebase needs the owner's account. Claude asks before creating anything there.
- **Real AWS (the owner asked for it):** one environment, at the end of phase 8, after the same Terraform worked on Floci. Before creating anything, Claude states the current cost and asks. The account needs MFA and a budget alert. AWS keys never go into the chat or into git. Everything is deleted afterwards, with written teardown steps.
- Secrets live in `.env`, never in git. `.env.example` lists the names.

## Left to the builder

Table columns, endpoint paths, token lifetimes, cache durations, and container sizes per environment.
