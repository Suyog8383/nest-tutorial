# Phase 6: Live Updates, Push and Photos Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** People see an order change the moment it happens, get a push notification when the app is closed, and dishes have photos.

**Architecture:** Each status change saves one outbox message, `order.changed`, in the order's transaction. Two listeners take it: one sends it to open WebSocket connections, the other puts push notifications in a BullMQ queue. Photos are checked and made smaller by the app, stored in S3 (Floci on this computer), and fetched by browsers straight from there. PostgreSQL stays the source of truth: live updates and pushes are hints, and `GET /orders/:id` is the answer.

**Tech Stack:** `@nestjs/websockets` and `@nestjs/platform-socket.io` 12.8, `@socket.io/redis-adapter`, `@nestjs/storage` 1.0, `sharp`, Floci 2.7.0, `firebase-admin` 14, on NestJS 12, Drizzle, PostgreSQL 17 and Redis 8

**Spec:** `docs/superpowers/specs/2026-12-28-food-delivery-design.md` (sections "Phases", "Modules", "Technical choices" and "Constraints")

**Docs to read first:** https://docs.nestjs.com/websockets/gateways.md, `websockets/adapter.md`, `tutorials/realtime-chat.md` (gateway, "Run more than one instance", production checklist), `application/file-storage.md`, `http/file-upload.md`, `security/cors.md`; https://firebase.google.com/docs/cloud-messaging/manage-tokens, `/error-codes`, `/web/get-started`, `/send/admin-sdk`

## Scope decisions

- **Socket.IO, not plain WebSockets or Server-Sent Events.** Rooms, reconnecting and sending across several instances are built in. SSE would also fit, because only the server talks; the lesson compares them.
- **The connection only goes one way.** A client sends nothing: everything that changes data stays a normal HTTP request, with its checks and status codes. The server decides who hears what, so nobody can ask for another person's order.
- **`transports: ['websocket']` only.** Without long-polling there is no need for sticky sessions with several instances.
- **An update holds the order's id, status and time**, nothing else. The client asks `GET` for the rest.
- **Live updates and pushes start in the outbox**, not after the commit in the service. That also covers payments, which commit elsewhere, and a crash between the commit and the send. The cost: up to about 1 second later.
- **Drivers don't hear about new ready orders.** They have no city or location in our data, so every driver would get every order.
- **Photos go through the app**, not straight to S3 with a signed link. The app must look at the bytes, remove the location from phone photos and make them small. At 5 MB each that is cheap enough. The lesson shows signed links and when they are better.
- **One photo per dish.** Restaurants get none: it would be the same code again.
- **Firebase only for push.** The app works without a Firebase account: `PUSH=log` writes a line instead of sending. Task 7 needs the owner's account.
- **A tiny test page** shows live updates and receives a push, as the spec allows. It runs on its own port and isn't part of the app.

## Global Constraints

- Everything in the constraints of phases 1 to 5 still applies: `tx` for every query in a transaction, no network call inside a database transaction (S3, Firebase and Redis are network calls), 404 for somebody else's data, jobs hold ids only, PostgreSQL on port 5433 only, never print or overwrite `.env` values (append only), no real secrets in tests or git, never commit on `main`.
- **The app starts and takes orders while Redis, S3 or Firebase is down.**
- **Device tokens and the Firebase key never appear** in responses, logs, Redis or git. The key file lies outside the repo.
- Floci listens on `127.0.0.1:4566` only and gets **no Docker socket** in this phase. Its version is pinned.
- **Nothing is created in Firebase without the owner's yes.** The owner creates the key file; it never goes into the chat.
- `sharp` and `firebase-admin` are the only big new packages. `npm audit --omit=dev` stays at 0 findings, or the finding is reported.
- Tests use no network: `InMemoryDisk` for photos, an in-memory push sender, Redis database 1. Observe keys stay empty.
- Work on `feature/phase-6-live-push-photos`.

## Review Focus

1. A connection stays open for days, or its user is deleted: it ends when its access token expires, and gets nothing after that. (Task 1)
2. Another customer, owner or driver is connected: they never get an update of an order that isn't theirs, also with several instances. (Tasks 2, 3)
3. Two people use one phone, one after the other: the second one's phone never shows the first one's orders. (Task 6)
4. Somebody uploads an HTML page named `.jpg`, a tiny file that unpacks to 30,000 × 30,000 pixels, a broken image, or a photo with GPS data. (Tasks 4, 5)
5. A push or live update arrives late, twice or in the wrong order: nobody reads "being cooked" after "delivered". (Tasks 2, 6)

## Who hears what

| Change | Live update to | Push to |
|---|---|---|
| `paid` | customer, owner | owner: a new order is waiting |
| `accepted` | customer, owner | customer |
| `rejected` | customer, owner | customer |
| `cancelled` by the customer | customer, owner | nobody |
| `cancelled` by the clock | customer, owner | customer |
| `ready` | customer, owner, driver if there is one | nobody |
| `picked_up`, `delivered` | customer, owner, driver | customer |

A push names the order number and the restaurant, never an address or an amount: it shows on a locked phone.

## Endpoints

| Request | Who | Answer |
|---|---|---|
| Socket.IO on the same port, `auth: { token: 'Bearer …' }` | anyone logged in | event `order.changed`: `{ orderId, status, changedAt }` |
| `PUT /restaurants/:id/dishes/:dishId/photo` (multipart, field `photo`) | its owner | 200 the dish with `photoUrl`; 400 no file or broken image, 404, 413 over 5 MB, 415 not JPEG, PNG or WebP |
| `DELETE /restaurants/:id/dishes/:dishId/photo` | its owner | 204, also when there is none |
| `POST /me/devices` `{ token }` | anyone logged in | 200 `{ id }`; the same token again gives the same id |
| `DELETE /me/devices/:id` | the device's user | 204, 404 |

A dish everywhere gains `photoUrl: string | null`.

## Tables

- **`dishes`:** `photo_key` text, nullable. The key, not the URL: the address can change, the key doesn't.
- **`devices`:** `id`, `user_id` (cascade, indexed), `token` text unique, `created_at`, `last_seen_at`. At most 10 per user: the one not seen for longest goes. The hourly cleanup deletes devices not seen for 60 days.

## Settings

| Name | Example | Meaning |
|---|---|---|
| `S3_ENDPOINT` | `http://localhost:4566` | Only for Floci. Empty means real AWS |
| `S3_REGION`, `S3_BUCKET` | `ap-south-1`, `food-photos-dev` | Where photos are |
| `PHOTOS_URL` | `http://localhost:4566/food-photos-dev` | Where browsers fetch them; later a CDN |
| `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` | `test`, `test` | Floci accepts anything. Real ones come from AWS itself in phase 8 |
| `CORS_ORIGINS` | `http://localhost:4200` | Web pages that may call the API. Empty (default) means none |
| `PUSH` | `log` (default) or `fcm` | `fcm` needs `GOOGLE_APPLICATION_CREDENTIALS`, the path of the key file |

## Files

| File | Responsibility |
|---|---|
| `src/live/live.gateway.ts` | Who may connect, for how long, and which room they join |
| `src/live/live.handler.ts` | Outbox message → event to the right rooms |
| `src/live/redis-io.adapter.ts` | Shares events between instances |
| `src/orders/order-events.ts` | `ORDER_CHANGED` and its type; written by `OrdersService` |
| `src/photos/photos.module.ts`, `photo.processor.ts`, `photos.handler.ts` | The disk, cleaning an image, deleting old files |
| `src/restaurants/dish-photos.service.ts` | The rules: whose dish, new key, forget the menu |
| `src/devices/*` | Registering and removing devices |
| `src/push/{push.handler,push.processor,push.sender,fcm.sender,log.sender,push.messages}.ts` | Fan-out, sending, texts |
| `test-page/` | Server and page for trying live updates and push |

Modules depend in one direction: `LiveModule` and `PushModule` → `OrdersModule`, `DevicesModule`. `OrdersModule` knows neither.

---

### Task 1: A connection that knows who you are

**Concepts:** HTTP polling, long-polling, SSE and WebSockets; the handshake; why a guard isn't enough for a connection; when a connection must end.

**Files:**
- Create: `src/live/live.module.ts`, `src/live/live.gateway.ts`, `test/support/live-client.ts`
- Modify: `src/app.module.ts`, `README.md`, `package.json` (`socket.io-client` as a dev dependency)
- Test: `test/live.e2e-spec.ts`

**Interfaces:**
- Consumes: `WsAuthenticator.authenticateConnection(client)` from `@nestjs/authentication`; `JwtAuth`
- Produces:
  - Every connection is in the room `userRoom(userId: number): string` → `user:<id>`
  - `LiveGateway.send(userIds: number[], event: 'order.changed', data: OrderChanged): void`
  - Test helper `connect(app, token?: string): Promise<{ socket: Socket; received: OrderChanged[] }>`

- [ ] **Step 1: Write the failing tests**

```ts
it('connects with an access token')
it('closes a connection without a token, with a wrong one, and with an expired one')
it('closes the connection when its token expires')      // a token that lives 1 s
it('puts two tabs of one user in the same room')
it('closes a connection that sends a message over 1 KB')
it('closes open connections when the app stops, in under 2 seconds')
```

- [ ] **Step 2: Run** `npm run test:e2e -- test/live`. Expected: FAIL.
- [ ] **Step 3: Implement.** `@WebSocketGateway({ transports: ['websocket'], maxHttpBufferSize: 1024 })`, no `@SubscribeMessage`. Join the room only after `authenticateConnection()` returned a user, and only if the socket is still connected. End it with a timer at the token's `exp`; clear the timer on `disconnect`.
- [ ] **Step 4: Run** `npm run test:e2e -- test/live`. Expected: PASS.
- [ ] **Step 5: Commit** `feat: accept live connections of logged-in users`

---

### Task 2: See the order move

**Concepts:** domain events, one event with several listeners, rooms, why the server chooses the room, at-most-once against at-least-once, events in the wrong order.

**Files:**
- Create: `src/orders/order-events.ts`, `src/live/live.handler.ts`
- Modify: `src/orders/orders.service.ts` (`change`, `markPaid`), `src/orders/orders.repository.ts` (`changeStatus` also returns `changedAt`), `README.md`
- Test: `test/live.e2e-spec.ts`; `test/{emails,refunds}.e2e-spec.ts` count their own topics only

**Interfaces:**
- Produces:

```ts
export const ORDER_CHANGED = 'order.changed';
export type OrderChanged = { orderId: number; status: OrderStatus; changedAt: string };
export type OrderChangedMessage = OrderChanged & { action: OrderAction };
```

  - Saved in the transaction of every change, with the outbox `key` `order:<id>`, so the messages of one order stay in order
  - `OrdersRepository.findPeople(orderId: number): Promise<{ customerId; ownerId; driverId: number | null } | null>`

- [ ] **Step 1: Write the failing tests**

```ts
it('tells the customer and the owner about every change, in order')   // paid → accepted → ready
it('tells the driver after they claimed the order')
it('tells nobody else: another customer, owner or driver')
it('sends the id, status and time, and nothing else')
it('tells nobody when the transaction fails')
it("doesn't fail or retry when nobody is connected")
```

- [ ] **Step 2: Run** `npm run test:e2e -- test/live`. Expected: FAIL.
- [ ] **Step 3: Implement.** The listener has its own `consumer` name. It never throws because of a socket problem: a late live update is worthless, and the client asks again when it reconnects. The README tells clients to call `GET` after each connect, and to ignore an update with an older `changedAt`.
- [ ] **Step 4: Run** the whole `npm run test:e2e`. Expected: PASS.
- [ ] **Step 5: Commit** `feat: send order changes to open connections`

---

### Task 3: Two instances, one conversation

**Concepts:** state in one process, publish/subscribe, Redis as a messenger, sticky sessions.

**Files:**
- Create: `src/live/redis-io.adapter.ts`
- Modify: `src/main.ts`, `test/support/app.ts` (the same adapter), `README.md`
- Test: `test/live-instances.e2e-spec.ts`

**Interfaces:**
- Produces: `setupLive(app: INestApplication): void`, called by `main.ts` and `createTestApp`

- [ ] **Step 1: Write the failing tests**

```ts
it('reaches a customer who is connected to the other instance')
it('sends each update once, not once per instance')
it('starts, and still reaches its own connections, while Redis is down')
it('reaches the other instance again when Redis is back')
it('stops in under 2 seconds while Redis is silent')
```

- [ ] **Step 2: Run** `npm run test:e2e -- test/live`. Expected: FAIL.
- [ ] **Step 3: Implement** with `@socket.io/redis-adapter` and two `ioredis` connections (a subscribed connection can do nothing else). Don't wait for Redis at startup. No offline queue on the publishing connection: old updates must not pile up. Log a lost connection once (`logOnce`).
- [ ] **Step 4: Run** `npm run test:e2e -- test/live`. Expected: PASS.
- [ ] **Step 5: Commit** `feat: share live updates between instances`

---

### Task 4: Photos in S3

**Concepts:** why files don't belong in the database or on the server's disk, object storage, buckets and keys, public against private, signed links, CDN and long cache times.

**Files:**
- Create: `src/photos/{photos.module,photos.handler}.ts`, `src/restaurants/dish-photos.service.ts`, `scripts/create-bucket.ts`
- Modify: `compose.yaml` (Floci), `src/db/schema.ts` + migration, `src/restaurants/*` (routes, `photoUrl`, delete a dish), `src/config/env.ts`, `src/db/seed.ts`, `.env.example`, the user's `.env` (append), `README.md`
- Test: `test/dish-photos.e2e-spec.ts`, `src/config/env.spec.ts`

**Interfaces:**
- Produces:
  - `DishPhotosService.replace(ownerId, restaurantId, dishId, image: Buffer): Promise<Dish>` and `.remove(ownerId, restaurantId, dishId): Promise<void>`
  - Disk `photos`; key `dishes/<uuid>.<ext>`; stored with `Cache-Control: public, max-age=31536000, immutable`
  - Outbox topic `photo.delete`, payload `{ key: string }`, with a delay of 5 minutes: a cached menu can still show the old photo for 60 s
  - `npm run storage:setup`: creates the bucket and allows everyone to read it; running it twice changes nothing

- [ ] **Step 1: Try Floci first.** Start `floci/floci:2.7.0` without the Docker socket. Create a bucket, upload with `S3Disk` (`forcePathStyle: true`), and fetch the file without a signature. If one of these doesn't work, stop and tell the owner what replaces it.
- [ ] **Step 2: Write the failing tests**

```ts
it('stores a photo, and the menu shows its address at once')      // the cached menu is forgotten
it('gives a new photo a new address, and deletes the old file later')
it('removes a photo, and answers 204 when there is none')
it("answers 404 for a dish of another restaurant or owner, and stores nothing")
it('answers 413 over 5 MB, 415 for HTML named .jpg, 400 without a file')
it('deletes the photo of a deleted dish')
it('deletes the new file again when saving its key fails')
it('answers 503 when storage is down, and the menu still works')
```

- [ ] **Step 3: Run** `npm run test:e2e -- test/dish-photos`. Expected: FAIL.
- [ ] **Step 4: Implement.** Multer keeps the file in memory (`fileSize: 5 MB`, `files: 1`). Check the owner before touching storage. Detect the type from the bytes with `detectContentType`. Upload first, then save the key in a transaction with the `photo.delete` message for the old one. Change the cache key from `menu:` to `menu:v2:`, so an entry saved by the old version isn't shown without `photoUrl`.
- [ ] **Step 5: Run** the whole `npm run test:e2e`. Expected: PASS.
- [ ] **Step 6: Commit** `feat: store dish photos in S3`

---

### Task 5: Don't trust an image

**Concepts:** untrusted files, decompression bombs, hidden data in photos (EXIF, GPS), CPU work in Node.js and the event loop, image formats.

**Files:**
- Create: `src/photos/photo.processor.ts`
- Modify: `src/restaurants/dish-photos.service.ts`, `README.md`
- Test: `src/photos/photo.processor.spec.ts`, `test/dish-photos.e2e-spec.ts`

**Interfaces:**
- Produces: `PhotoProcessor.clean(image: Buffer): Promise<Buffer>`: always WebP, at most 1200 pixels on the longer side, never made larger, turned the right way up, without any metadata. Throws `BadRequestException` for an image that can't be read.

- [ ] **Step 1: Write the failing tests** (images are made with `sharp` in the test)

```ts
it('makes a 4000 × 3000 photo at most 1200 pixels wide')
it("doesn't enlarge a small photo")
it('removes the GPS position and turns the photo the right way up')
it('refuses a broken image and one with more than 50 million pixels')
it('still answers other requests while it works on a large photo')
```

- [ ] **Step 2: Run** `npm test`. Expected: FAIL.
- [ ] **Step 3: Implement** with `sharp` (`limitInputPixels: 50_000_000`, `.rotate()` before `.resize()`, `.webp()`). It works on its own threads, so the event loop stays free.
- [ ] **Step 4: Run** `npm test` and `npm run test:e2e -- test/dish-photos`. Expected: PASS.
- [ ] **Step 5: Commit** `feat: clean and shrink uploaded photos`

---

### Task 6: Push, without Firebase yet

**Concepts:** how a push reaches a closed app, device tokens, fan-out, one job per device, temporary and permanent errors, a message that is too late.

**Files:**
- Create: `src/devices/*`, `src/push/*` except `fcm.sender.ts`, a migration
- Modify: `src/config/env.ts`, `src/jobs/{jobs.module,cleanup.service}.ts`, `src/db/seed.ts`, `README.md`
- Test: `test/{devices,push}.e2e-spec.ts`, `test/{cleanup,seed}.e2e-spec.ts`

**Interfaces:**
- Produces:

```ts
export type PushMessage = { title: string; body: string; data: { orderId: string; status: string } };
export type PushResult = 'sent' | 'unknown-device';   // any other problem throws
export abstract class PushSender {
  abstract send(token: string, message: PushMessage): Promise<PushResult>;
}
```

  - Queue `push`, job `{ deviceId: number; orderId: number; status: OrderStatus }`, job id `<message id>-<device id>`, 5 attempts from 10 s (about 2.5 minutes)
  - `DevicesService.register(userId, token): Promise<{ id: number }>`, `.remove(userId, id): Promise<void>`

- [ ] **Step 1: Write the failing tests**

```ts
// devices
it('registers a device, and gives the same id the second time')
it('moves a device to the user who logs in on it now')
it('keeps the 10 devices seen last')
it("answers 404 for another user's device")
it('never shows a token in a response')
// push
it('pushes to every device of the customer when the restaurant accepts')
it('tells the owner about a new paid order')
it('pushes nothing when the customer cancels')
it('tries one failing device again, without a second push to the others')
it('deletes a device that the push service no longer knows')
it('pushes nothing when the order has moved on, or the event is older than 10 minutes')
it('pushes nothing to a device that changed its user while the job waited')
it('keeps no token in Redis or the logs')
```

- [ ] **Step 2: Run** `npm run test:e2e -- test/devices test/push`. Expected: FAIL.
- [ ] **Step 3: Implement.** The worker reads the device, its user and the order again before sending. Registering is one `INSERT … ON CONFLICT (token) DO UPDATE`. `LogPushSender` logs the device id and title.
- [ ] **Step 4: Run** the whole `npm run test:e2e`. Expected: PASS.
- [ ] **Step 5: Commit** `feat: queue push notifications for each device`

---

### Task 7: A real push from Firebase

**Concepts:** what Firebase does and doesn't do here, service accounts, public and secret keys, service workers, CORS.

**The owner does first** (Claude explains each step and never sees the key): create a Firebase project on the free Spark plan, add a web app, create the web push (VAPID) key, and download a service account key to a folder outside the repo.

**Files:**
- Create: `src/push/fcm.sender.ts`, `test-page/{server.ts,index.html,firebase-messaging-sw.js}`
- Modify: `src/config/env.ts`, `src/main.ts` (CORS), `package.json` (`test-page`), `.gitignore`, `.env.example`, `README.md`
- Test: `src/push/fcm.sender.spec.ts`, `test/cors.e2e-spec.ts`, `src/config/env.spec.ts`

**Interfaces:**
- Consumes: `PushSender`, `PushMessage`, `PushResult` from Task 6
- Produces: `FcmPushSender`; `PUSH=fcm` picks it. The message lives 10 minutes at FCM too.

- [ ] **Step 1: Write the failing tests** (`firebase-admin`'s messaging object is replaced)

```ts
it('says unknown-device when FCM answers UNREGISTERED')
it('throws on 429, 500 and 503, so the queue tries again')
it('gives up at once when our own key is refused')
it("keeps the token out of the error's text")
it('stops the app at startup when PUSH is fcm and there is no key file')
it('lets only the origins in CORS_ORIGINS read an answer')
```

- [ ] **Step 2: Run** `npm test` and `npm run test:e2e -- test/cors`. Expected: FAIL.
- [ ] **Step 3: Implement.** The page has a login form for the example accounts, a list of live updates and a "Turn on push" button. The web app's config and VAPID key are public by design; they still come from `.env`, because every owner has their own.
- [ ] **Step 4: Run** all tests. Expected: PASS.
- [ ] **Step 5: With the owner:** open the page, turn on push, close the tab, accept the order with `curl`, and see the notification. If the owner has no account yet, do Task 8 first and leave this step open.
- [ ] **Step 6: Commit** `feat: send push notifications with Firebase`

---

### Task 8: README and final check

**Files:** `README.md`, `docs/superpowers/specs/2026-12-28-food-delivery-design.md` only if a decision changed

- [ ] **Step 1: Update `README.md`:** live updates (how a client connects and catches up), photos, push, the new settings, what happens without Redis, S3 or Firebase.
- [ ] **Step 2: Verify** in parallel: `npx tsc --noEmit`, `npm run lint`, `npm test`, `npm run test:e2e`, `npm run build`, `npm audit --omit=dev`. All pass.
- [ ] **Step 3: Demo** on the seeded test database with two instances and Observe keys empty: a customer connected to B sees an order that was changed on A; a phone photo goes in at 4 MB and comes out small and without GPS; S3 stopped, orders still work.
- [ ] **Step 4: Commit** `docs: describe live updates, photos and push`

---

## Lesson after each task

Each task ends with a picture and example, small code, a short interview answer, then one question. Wait for the owner before the next task.

| Task | Show | Ask |
|---|---|---|
| 1 | Calling the restaurant every minute against staying on the line | Why must the connection end when the token expires? |
| 2 | One announcement, two listeners | A client was offline for 5 minutes. How does it catch up? |
| 3 | Two switchboards, and a wire between them | What did we need Redis for this time? |
| 4 | A photo album (S3) and a note where the photo is (PostgreSQL) | Why does a new photo get a new name? |
| 5 | What is hidden in a phone photo | Why isn't the file name `.jpg` enough? |
| 6 | One letter for each phone | Why delete a device when Firebase doesn't know it? |
| 7 | Which key may be public, and which never | What would you use for a chat: push or WebSocket? |
| 8 | One change on its way to three screens | What works without Redis, without S3, without Firebase? |
