# Phase 1: Database, Restaurants and Menus Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Customers can browse approved restaurants and their menus, served from PostgreSQL.

**Architecture:** PostgreSQL runs in Docker. Drizzle defines the tables in one schema file, and SQL migrations are generated from it and applied as a separate step, never at app startup. The restaurants module has a controller (HTTP), a service (rules) and a repository (queries).

**Tech Stack:** NestJS 12, `@nestjs/config`, `@nestjs/drizzle`, `drizzle-orm@rc` and `drizzle-kit@rc` (v1), `pg`, Zod, PostgreSQL 17, Vitest, Supertest

**Spec:** `docs/superpowers/specs/2026-12-28-food-delivery-design.md`

## Scope decision

There is no login until phase 2, so phase 1 has **read endpoints only**. Data comes from a seed script. Endpoints that change data arrive in phase 2 together with the permission checks that protect them. `quantity` on dishes arrives in phase 3 with orders.

## Global Constraints

- Money is stored as whole paise (integers), never decimals. Currency is INR.
- `APP_ENV` is `dev`, `qa`, `stage` or `prod`; `NODE_ENV` is separate. Code reads specific settings and doesn't branch on the environment name.
- A missing or invalid setting stops the app at startup with a clear message.
- Secrets live in `.env`, never in git. `.env.example` lists the names. Never print or overwrite existing `.env` values; only append.
- Controllers handle HTTP, services hold rules, repositories hold queries.
- PostgreSQL uses host port **5433**, bound to `127.0.0.1`. Port 5432 belongs to another PostgreSQL on this machine; don't touch it.
- ESM: relative imports end in `.js`; never `import type` an injected class.
- Commit on `feature/phase-1-database`, never on `main`.

## Review Focus

1. `limit` or `after` is out of range or not a number (`limit=0`, `limit=1000`, `after=abc`): 400. (Task 3)
2. City in another case or with spaces (`?city=%20PUNE%20`): same result as `Pune`. (Task 3)
3. Menu of a restaurant that isn't approved: 404, the same as one that doesn't exist. (Task 4)
4. An id larger than PostgreSQL's `integer` (`/restaurants/99999999999/menu`): 400, not 500. (Task 4)
5. `?city=` empty, or `city` given twice: 400. (Task 3)

## Files

| File | Responsibility |
|---|---|
| `compose.yaml`, `docker/postgres/01-test-db.sql` | Local PostgreSQL with dev and test databases |
| `.env.example` | Names of all settings |
| `src/config/env.ts` | Settings schema |
| `src/db/schema.ts` | Tables |
| `src/db/seed.ts` | Example data |
| `drizzle.config.ts`, `drizzle/` | Migration tool config, generated SQL |
| `src/restaurants/*` | Module, controller, service, repository, request schemas |
| `test/global-setup.ts`, `test/support/*` | Test database preparation and helpers |

---

### Task 1: PostgreSQL in Docker and validated settings

**Concepts:** containers, volumes, configuration per environment, failing fast.

**Files:**
- Create: `compose.yaml`, `docker/postgres/01-test-db.sql`, `.env.example`, `src/config/env.ts`
- Modify: `src/app.module.ts`, `src/main.ts`, `package.json`, `.gitignore`; append to `.env`
- Test: `src/config/env.spec.ts`

**Interfaces:**
- Produces: `envSchema` (Zod object) and `type Env = z.infer<typeof envSchema>`. `ConfigService<Env, true>` is injectable everywhere.

- [ ] **Step 1: Install** `npm i @nestjs/config`

- [ ] **Step 2: Write the failing test** `src/config/env.spec.ts`

```ts
const valid = { APP_ENV: 'dev', DATABASE_URL: 'postgres://u:p@localhost:5433/db' };

it('applies defaults and converts PORT to a number', () => {
  expect(envSchema.parse(valid)).toMatchObject({ PORT: 3000, NODE_ENV: 'development' });
  expect(envSchema.parse({ ...valid, PORT: '4000' }).PORT).toBe(4000);
});
it.each([
  { ...valid, APP_ENV: 'production' },
  { ...valid, DATABASE_URL: 'mysql://localhost/db' },
  { ...valid, PORT: '70000' },
  { APP_ENV: 'dev' },
])('rejects %j', (env) => expect(envSchema.safeParse(env).success).toBe(false));
```

- [ ] **Step 3: Run** `npm test`. Expected: FAIL, `./env.js` not found.

- [ ] **Step 4: Implement `envSchema`**
  - `APP_ENV`: `dev | qa | stage | prod`, required
  - `NODE_ENV`: `development | test | production`, default `development`
  - `PORT`: integer 1 to 65535, default 3000
  - `DATABASE_URL`: URL with protocol `postgres:` or `postgresql:`, required

- [ ] **Step 5: Run** `npm test`. Expected: PASS.

- [ ] **Step 6: Wire it in.** In `AppModule`, add `ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true, validationSchema: envSchema })` as the first import. `ignoreEnvFile` is right because the npm scripts already load `.env` with `--env-file`, and deployed environments set real variables. In `main.ts`, read `PORT` from `ConfigService<Env, true>`.

- [ ] **Step 7: Create the database container**
  - `compose.yaml`: service `postgres`, image `postgres:17-alpine`, port `127.0.0.1:5433:5432`, user and password `food`, database `food_delivery`, named volume `pgdata` at `/var/lib/postgresql/data`, `./docker/postgres` mounted read-only at `/docker-entrypoint-initdb.d`, `pg_isready` healthcheck.
  - `docker/postgres/01-test-db.sql`: `CREATE DATABASE food_delivery_test;`
  - npm scripts: `db:up` = `docker compose up -d --wait`, `db:down` = `docker compose down`.

- [ ] **Step 8: Settings files**
  - `.env.example`: `APP_ENV=dev`, `PORT=3000`, `DATABASE_URL=postgres://food:food@localhost:5433/food_delivery`, `ALLOW_DB_RESET=true`, and empty `OBSERVE_APP_KEY=`, `OBSERVE_APP_SECRET=`.
  - Append the first four to `.env`, only where missing.
  - `.gitignore`: replace the five dotenv lines with `.env`, `.env.*`, `!.env.example`.

- [ ] **Step 9: Verify**
  - `npm run db:up` ends healthy; `docker compose exec postgres psql -U food -l` lists both databases.
  - `npm start` starts. `npm run build && APP_ENV=wrong node dist/main` exits with an error naming `APP_ENV` and `DATABASE_URL`.
  - `git check-ignore .env .env.prod` prints both; `git check-ignore .env.example` prints nothing.

- [ ] **Step 10: Commit** `feat: add PostgreSQL container and validated settings`

---

### Task 2: Tables, migration and seed data

**Concepts:** relations, primary and foreign keys, constraints, migrations, SQL vs NoSQL.

**Files:**
- Create: `src/db/schema.ts`, `src/db/seed.ts`, `drizzle.config.ts`, `drizzle/` (generated), `test/global-setup.ts`, `test/support/db.ts`
- Modify: `src/app.module.ts`, `vitest.config.e2e.ts`, `package.json`
- Test: `test/schema.e2e-spec.ts`

**Interfaces:**
- Produces: tables `users`, `restaurants`, `dishes` from `src/db/schema.ts`; `NodePgDatabase` injectable with `@InjectDrizzle()`.
- Produces for tests, in `test/support/db.ts`:
  - `openTestDb(): NodePgDatabase & { $client: Pool }`
  - `resetDb(db: NodePgDatabase): Promise<void>`: truncates the three tables and restarts their ids
  - `addOwner(db: NodePgDatabase, email?: string): Promise<number>`: returns the user id
  - `addRestaurant(db: NodePgDatabase, values: { ownerId: number; name?: string; city?: string; status?: 'pending' | 'approved' }): Promise<number>`: defaults to approved, in `Pune`
  - `addDish(db: NodePgDatabase, values: { restaurantId: number; name?: string; pricePaise?: number; isAvailable?: boolean }): Promise<number>`

**Tables** (all ids are `integer generated always as identity`; `created_at` is `timestamptz not null default now()`)

| Table | Columns | Rules |
|---|---|---|
| `users` | `id`, `email`, `name`, `role`, `created_at` | `role` enum `customer, restaurant_owner, driver, admin`; `email` unique, check `email = lower(email)` |
| `restaurants` | `id`, `owner_id`, `name`, `city`, `status`, `created_at` | `owner_id` → `users`, on delete restrict; `status` enum `pending, approved`, default `pending` |
| `dishes` | `id`, `restaurant_id`, `name`, `price_paise`, `is_available`, `created_at` | `restaurant_id` → `restaurants`, on delete cascade; check `price_paise > 0`; unique (`restaurant_id`, `name`); `is_available` default true |

- [ ] **Step 1: Install** `npm i @nestjs/drizzle drizzle-orm@rc pg` and `npm i -D drizzle-kit@rc @types/pg`

- [ ] **Step 2: Test setup.** `vitest.config.e2e.ts`: `globalSetup: './test/global-setup.ts'`, `fileParallelism: false` (the files share one database), and `env` with `APP_ENV: 'dev'`, `NODE_ENV: 'test'`, `DATABASE_URL` for `food_delivery_test`. `global-setup.ts` applies `./drizzle` to that same URL with `migrate()` from `drizzle-orm/node-postgres/migrator`, then closes its pool. Export the URL as `TEST_DATABASE_URL` from `test/support/test-database-url.ts` and import it in both.

- [ ] **Step 3: Write the failing tests** `test/schema.e2e-spec.ts`, with `resetDb` before each. Assert the PostgreSQL code found by walking `error.cause`.

```ts
it('refuses a duplicate email', ...)                    // 23505
it('refuses an email with capital letters', ...)        // 23514
it('refuses a restaurant whose owner does not exist')   // 23503
it('refuses a dish with price 0', ...)                  // 23514
it('refuses two dishes with one name in a restaurant')  // 23505
it('deletes the dishes when their restaurant is deleted', ...) // 0 dishes left
it('refuses to delete a user who owns a restaurant', ...)      // 23001 or 23503
```

- [ ] **Step 4: Run** `npm run test:e2e`. Expected: FAIL, `src/db/schema.js` not found.

- [ ] **Step 5: Implement** `schema.ts` per the table above, and `drizzle.config.ts` (dialect `postgresql`, schema `./src/db/schema.ts`, out `./drizzle`, url from `DATABASE_URL`). Scripts:
  - `db:generate` = `drizzle-kit generate`
  - `db:migrate` = `node --env-file=.env node_modules/drizzle-kit/bin.cjs migrate` (check the real path in the package's `bin` field)

- [ ] **Step 6: Generate** `npm run db:generate -- --name=init`, then read the SQL and compare it with the table above.

- [ ] **Step 7: Run** `npm run test:e2e`. Expected: PASS, 7 tests.

- [ ] **Step 8: Register** `DrizzleModule.forRootAsync` in `AppModule`, with `drizzle` from `drizzle-orm/node-postgres` and `connection` from `ConfigService`. No migration at startup.

- [ ] **Step 9: Seed script** `src/db/seed.ts`. Exits with code 1 and changes nothing unless `ALLOW_DB_RESET` is `true`. In one transaction it empties the three tables, then adds 1 admin, 2 owners, 1 customer, 1 driver; 25 approved restaurants (15 in Pune, 10 in Mumbai) and 1 pending in Pune; 5 dishes each, one of them unavailable. Emails use `@example.com`. Script `db:seed` = `nest build && node --env-file=.env dist/db/seed.js`.

- [ ] **Step 10: Verify** `npm run db:migrate && npm run db:seed` twice in a row; `select count(*) from restaurants` gives 26 both times. With `ALLOW_DB_RESET=false` set in the shell (it wins over `.env`), the seed exits 1 and the count is still 26.

- [ ] **Step 11: Commit** `feat: add users, restaurants and dishes tables`

---

### Task 3: List restaurants

**Concepts:** cursor pagination vs offset, indexes, reading a query plan, not leaking internal fields.

**Files:**
- Create: `src/restaurants/restaurants.{module,controller,service,repository,schemas}.ts`, `test/support/app.ts`
- Modify: `src/app.module.ts`, `src/db/schema.ts` (index), `drizzle/` (second migration)
- Test: `test/restaurants.e2e-spec.ts`

**Interfaces:**
- Consumes: tables and test helpers from Task 2.
- Produces:
  - `type RestaurantSummary = { id: number; name: string; city: string }`
  - `type Page<T> = { items: T[]; nextCursor: number | null }`
  - `listRestaurantsSchema` → `{ city?: string; after?: number; limit: number }`
  - `idSchema`: number from text, integer, 1 to 2147483647
  - `RestaurantsRepository.listApproved(query: ListRestaurants): Promise<Page<RestaurantSummary>>`
  - `RestaurantsService.list(query: ListRestaurants): Promise<Page<RestaurantSummary>>`
  - `createTestApp(): Promise<INestApplication<App>>`

`GET /restaurants?city=Pune&limit=20&after=40`: approved restaurants ordered by `id`. `limit` is 1 to 50, default 20. `after` follows `idSchema`. `city` is trimmed, 1 to 100 characters, and matched ignoring case.

- [ ] **Step 1: Write the failing tests**

```ts
it('returns only approved restaurants, without ownerId or status')
  // body toEqual { items: [{ id, name, city }], nextCursor: null }
it('pages through 5 restaurants with limit=2 without gaps or repeats')
  // page sizes 2, 2, 1; ids equal all 5 in order; last nextCursor null
it('has no next page when the last page is exactly full')  // 2 rows, limit=2 → nextCursor null
it.each(['Pune', 'pune', '%20PUNE%20'])('filters by city %s') // only the Pune one
it('returns an empty page for an unknown city')            // { items: [], nextCursor: null }
it.each(['limit=0', 'limit=51', 'limit=abc', 'after=abc', 'after=0', 'city=', 'city=a&city=b'])(
  'answers 400 for ?%s')
```

- [ ] **Step 2: Run** `npm run test:e2e`. Expected: the new tests FAIL with 404.

- [ ] **Step 3: Implement** the five files and register `RestaurantsModule`. Validate with `@Query({ schema: listRestaurantsSchema })`. The repository selects only the three public columns and fetches `limit + 1` rows; the extra row means there is a next page.

- [ ] **Step 4: Run** `npm run test:e2e`. Expected: PASS.

- [ ] **Step 5: Measure, then index.** In `food_delivery_test`, insert 200,000 approved restaurants across 200 cities with `generate_series`, run `ANALYZE`, and save the `EXPLAIN ANALYZE` of the city query. Add index `restaurants_approved_city_idx` on (`lower(city)`, `id`) where `status = 'approved'`, generate migration `restaurants_city_index`, apply it, and run the same `EXPLAIN ANALYZE`. Expected: the plan now uses `restaurants_approved_city_idx`. Keep both outputs for the lesson, then truncate the table.

- [ ] **Step 6: Run** `npm run test:e2e`. Expected: PASS.

- [ ] **Step 7: Commit** `feat: list approved restaurants with cursor pagination`

---

### Task 4: Show a menu

**Concepts:** joins and the N+1 problem, 404 without revealing hidden data, money as integers.

**Files:**
- Modify: `src/restaurants/restaurants.{controller,service,repository}.ts`
- Test: `test/restaurants.e2e-spec.ts`

**Interfaces:**
- Consumes: `RestaurantSummary`, `idSchema`, `createTestApp` from Task 3.
- Produces:
  - `type Menu = { restaurant: RestaurantSummary; dishes: { id: number; name: string; pricePaise: number; isAvailable: boolean }[] }`
  - `RestaurantsRepository.findApprovedMenu(id: number): Promise<Menu | null>`
  - `RestaurantsService.menu(id: number): Promise<Menu>`: throws `NotFoundException('Restaurant not found')`

`GET /restaurants/:id/menu`: dishes ordered by name. Unavailable dishes are included with `isAvailable: false`, so a client can show them as sold out.

- [ ] **Step 1: Write the failing tests**

```ts
it('returns the restaurant and its dishes ordered by name')  // exact body, pricePaise: 24900
it('does not include dishes of another restaurant')
it('returns an empty list for a restaurant without dishes')  // 200, dishes: []
it('answers the same 404 for a pending and a missing restaurant') // bodies toEqual each other
it.each(['abc', '0', '-1', '1.5', '99999999999'])('answers 400 for id %s')
```

- [ ] **Step 2: Run** `npm run test:e2e`. Expected: the new tests FAIL.

- [ ] **Step 3: Implement.** One query: `restaurants` left join `dishes`. A left join keeps a restaurant that has no dishes.

- [ ] **Step 4: Run** `npm run test:e2e`. Expected: PASS.

- [ ] **Step 5: Commit** `feat: show a restaurant's menu`

---

### Task 5: Final check and README

**Files:**
- Modify: `README.md`

- [ ] **Step 1:** Replace the generated README text with: what the project is, first-time setup (`cp .env.example .env`, `npm install`, `npm run db:up`, `db:migrate`, `db:seed`, `start:dev`), the two endpoints with a `curl` example each, and how to run tests.

- [ ] **Step 2: Verify** in parallel: `npx tsc --noEmit`, `npm run lint`, `npm test`, `npm run test:e2e`. All pass.

- [ ] **Step 3: Demo.** Start the app on seeded data and call: page 1 and 2 of `/restaurants?city=pune&limit=10` (10, then 5 items), a menu, the pending restaurant's menu (404), `limit=0` (400).

- [ ] **Step 4: Commit** `docs: describe setup and endpoints`

---

## Lesson after each task

The owner is here to learn, so each task ends with a short explanation using real output, then questions.

| Task | Show | Ask |
|---|---|---|
| 1 | The startup error when a setting is missing | Why is crashing at startup better than starting with a wrong setting? |
| 2 | The generated SQL; the database refusing bad rows; the same data modelled in Firestore | The app already validates input. Why also put rules in the database? |
| 3 | The query plan before and after the index | Indexes make reads faster. Why not index every column? |
| 4 | One join next to the N+1 version | Why answer 404 instead of 403 for a pending restaurant? |
