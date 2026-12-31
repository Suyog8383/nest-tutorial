# Food delivery API

The backend of a food delivery app, built with NestJS, PostgreSQL and Redis to learn backend development one phase at a time.

**Done so far:** customers can browse approved restaurants and their menus (phase 1). People can sign up and log in, owners manage their own restaurants, and admins approve new ones (phase 2). Customers order, restaurants cook and drivers deliver (phase 3). Customers pay, and get their money back when an order is cancelled or rejected (phase 4). Menus come from a cache, late orders end by themselves, and customers and admins get emails (phase 5). People see an order change at once, get a push when the app is closed, and dishes have photos (phase 6). Deployment comes in a later phase, described in the [design](docs/superpowers/specs/2026-12-28-food-delivery-design.md).

## First-time setup

You need Node.js and Docker.

```bash
cp -n .env.example .env   # your settings; -n keeps an existing .env
openssl rand -base64 32   # paste the result into .env as JWT_SECRET
echo "whsec_$(openssl rand -base64 32)"   # and this one as PAYMENTS_WEBHOOK_SECRET
npm install
npm run db:up             # start PostgreSQL (port 5433), Redis (6380), Mailpit (8025) and Floci (4566) in Docker
npm run storage:setup     # create the bucket for photos in Floci
npm run db:migrate        # create the tables
npm run db:seed           # delete all data, then add example data
npm run start:dev         # http://localhost:3000
npm run provider          # in a second terminal: a fake payment provider
```

Restart `npm run provider` each time you seed: order ids start again from 1, and it would still remember payments of the old orders.

If the app stops at startup, the error names the setting that is missing or wrong in `.env`.

`npm run db:down` stops them. All except Mailpit keep their data.

The payment settings in `.env`:

| Setting | Meaning |
|---|---|
| `PAYMENTS_API_URL`, `PAYMENTS_API_KEY` | Where the provider is, and our key for it |
| `PAYMENTS_WEBHOOK_SECRET` | Checks that a message really comes from the provider |
| `OUTBOX_RELAY` | `on` sends waiting refunds, and passes waiting emails and pushes on to the queue; with `off` they stay in the database |

Also in `.env`:

| Setting | Meaning |
|---|---|
| `REDIS_URL` | Redis, for the cache, the jobs and live updates |
| `JOBS` | `on` (default) runs the scheduled jobs and sends the emails and pushes in this process; with `off` it does neither |
| `SMTP_URL`, `MAIL_FROM` | The mail server, and the sender of our emails |
| `PUSH`, `GOOGLE_APPLICATION_CREDENTIALS` | `log` or `fcm`, and the path of Firebase's key file; see [Push notifications](#push-notifications) |
| `CORS_ORIGINS` | Web pages that may call the API, with commas between, such as `http://localhost:4200`. Empty: none |
| `FIREBASE_WEB_…` | Only for the test page |
| `S3_ENDPOINT` | The address of Floci, which pretends to be AWS. Empty means real AWS |
| `S3_REGION`, `S3_BUCKET` | Where the photos of dishes are stored |
| `PHOTOS_URL` | Where browsers fetch the photos |
| `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` | The keys for S3. Floci accepts any |

### Example accounts

The seed creates these accounts, all with the password `local-dev-password`. It only runs on a local database.

| Email | Role |
|---|---|
| `customer@example.com` | customer |
| `owner1@example.com`, `owner2@example.com` | restaurant_owner |
| `driver@example.com` | driver |
| `admin@example.com` | admin |

## Try it

**In the browser:** open <http://localhost:3000/docs>. Call `POST /auth/token` with an example account, copy the `accessToken`, and paste it under **Authorize**. The page exists only when `API_DOCS=true` is in `.env`.

**In the terminal:** log in as an owner:

```bash
curl localhost:3000/auth/token \
  -H 'content-type: application/json' \
  -d '{"email":"owner1@example.com","password":"local-dev-password"}'
```

The answer has an `accessToken`, which works for 15 minutes, and a `refreshToken`, which gets you a new pair. Send the access token with every request:

```bash
TOKEN='paste the accessToken here'

curl localhost:3000/me -H "Authorization: Bearer $TOKEN"

curl localhost:3000/restaurants \
  -H "Authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' \
  -d '{"name":"Spice Route","city":"Pune"}'
```

The new restaurant is `pending`: customers get a 404 until an admin approves it. Log in as `admin@example.com`, then:

```bash
curl -X POST localhost:3000/admin/restaurants/PASTE_ID_HERE/approve \
  -H "Authorization: Bearer $TOKEN"
```

## Endpoints

| Endpoint | Who | What it does |
|---|---|---|
| `POST /auth/sign-up` | anyone | Create an account: `email`, `password` (12 to 128 characters), `name`, `role` (not `admin`) |
| `POST /auth/token` | anyone | Log in |
| `POST /auth/token/refresh` | anyone with a refresh token | Swap a `refreshToken` for a new pair; each one works once |
| `POST /auth/token/revoke` | anyone with a refresh token | Log out |
| `GET /me` | logged in | Your account |
| `POST /me/devices` | logged in | Get pushes on this phone or browser: `token`. The answer has the device's `id` |
| `DELETE /me/devices/:id` | logged in | No more pushes on this device |
| `GET /restaurants` | anyone | Approved restaurants |
| `GET /restaurants/:id/menu` | anyone | The menu of an approved restaurant |
| `GET /me/restaurants`, `GET /me/restaurants/:id/menu` | owner | Your restaurants, pending ones included |
| `POST /restaurants`, `PATCH /restaurants/:id` | owner | Add or change a restaurant: `name`, `city` |
| `POST /restaurants/:id/dishes` | owner | Add a dish: `name`, `pricePaise`, `isAvailable`, `quantity` (left out or `null`: no limit) |
| `PATCH`, `DELETE /restaurants/:id/dishes/:dishId` | owner | Change or delete a dish |
| `PUT`, `DELETE /restaurants/:id/dishes/:dishId/photo` | owner | Set or remove a dish's photo: JPEG, PNG or WebP, at most 5 MB, as a file named `photo` |
| `POST /orders` | customer | Order from one restaurant: `restaurantId`, `items` (`dishId`, `quantity` 1 to 20), `deliveryAddress`. Needs an `Idempotency-Key` header |
| `GET /orders`, `GET /orders/:id` | customer | Your orders, newest first |
| `POST /orders/:id/payment` | customer | Get the provider's page to pay for an order |
| `GET /orders/:id/payments` | customer | An order's payments, and their refunds |
| `POST /orders/:id/cancel` | customer | Cancel an order the restaurant hasn't accepted yet |
| `POST /webhooks/payments` | the payment provider | Hear about a payment; needs the provider's signature |
| `GET /restaurants/:id/orders?status=paid` | owner | Your restaurant's orders by status, oldest first |
| `POST /restaurants/:id/orders/:orderId/accept` | owner | Accept a paid order |
| `POST /restaurants/:id/orders/:orderId/reject` | owner | Reject a paid order |
| `POST /restaurants/:id/orders/:orderId/ready` | owner | The food is ready to pick up |
| `GET /deliveries/available?city=pune` | driver | Ready orders without a driver, at most 50, longest waiting first; no address yet |
| `POST /deliveries/:orderId/claim` | driver | Take an order; one at a time |
| `POST /deliveries/:orderId/pick-up` | driver | You have the food |
| `POST /deliveries/:orderId/deliver` | driver | The customer has the food |
| `GET /me/deliveries` | driver | Your deliveries, newest first |
| `GET /admin/restaurants?status=pending` | admin | Restaurants by status |
| `POST /admin/restaurants/:id/approve` | admin | Show a restaurant to customers |
| `GET /admin/orders?status=paid` | admin | All orders, or those with one status, newest first, with the customer, the driver and the last change |
| `GET /admin/failed-refunds` | admin | Refunds that were given up, and why; at most 50, newest first |
| `POST /admin/failed-refunds/:id/retry` | admin | Try a refund again, 30 more times |

| Status | Meaning |
|---|---|
| 400 | The request is not valid |
| 401 | Not logged in, a wrong or expired token, or a webhook with a wrong signature |
| 403 | Logged in, but your role can't do this |
| 404 | It doesn't exist, or it isn't yours |
| 409 | The email or dish name is already taken, a dish is sold out or not available, the order's status doesn't allow the change, or a driver can't take the order |
| 413, 415 | The photo is over 5 MB, or not a JPEG, PNG or WebP image |
| 422 | This `Idempotency-Key` was already used for another request |
| 502, 504 | The payment provider failed or didn't answer; try again |
| 503 | Photos can't be stored right now, or too many are waiting; try again later |
| 429 | Too many requests; `Retry-After` headers say how long to wait |

Rate limits, per IP address:

| Request | Limit |
|---|---|
| Log in | 5 per email and 30 in total, every 15 minutes; successful logins count too |
| Sign up | 10 per hour |
| Everything else | 100 per minute for each endpoint |

Restarting the app resets the counts.

### Retrying an order safely

`POST /orders` needs an `Idempotency-Key` header, so a lost answer or a second tap doesn't make two orders. The app makes a random key when the customer taps "Place order", and sends the same key when it retries. For 24 hours, the same key gets:

| Situation | Answer |
|---|---|
| The first request finished | The first answer again, also when it was a 400, 404 or 409, with `Idempotent-Replayed: true` |
| The first request is still running | 409 with the code `IDEMPOTENCY_KEY_IN_USE`; try again after `Retry-After` seconds |
| The first request failed with a 5xx | It runs again |
| The request is different | 422 |

After fixing the problem, such as a dish that was sold out, send a new key.

One gap is left: if the server crashes after saving the order but before saving its answer, a retry makes a second, unpaid order.

### An order's life

```
pending_payment ──→ paid ──→ accepted ──→ ready ──→ picked_up ──→ delivered
       │             ├→ rejected   (restaurant)
       └→ cancelled ←┘             (customer)
```

An order that nobody pays for in 15 minutes is cancelled by itself. So is a paid order that the restaurant doesn't answer in 10 minutes, and the customer gets the money back. A job looks for those every minute.

The customer gets an email when an order is paid, rejected, or cancelled by itself. Locally, emails go to Mailpit, a fake inbox: open http://localhost:8025. An email is saved with the change (outbox), then waits in Redis (queue), so no request waits for the mail server. If that is down, the email is tried 10 times in about 45 minutes.

Admins get an email when an order is ready for 30 minutes without a driver (once), and when refunds were given up (every hour until none is left).

Another job runs every hour. It deletes expired idempotency keys, the ids of webhooks and messages older than 30 days, and devices that were not seen for 60 days.

Any other change answers 409. A cancelled or rejected order returns its limited dishes to the menu, and the customer gets the money back. If the provider doesn't answer, the refund is tried again for about 2.5 to 5 hours, 30 times in total, with longer and longer waits. After that, or when the provider refuses it, an admin can see it and retry it. Only the payment provider's message makes an order `paid`.

To follow one order, log in as each person and keep the tokens:

```bash
login() {
  curl -s localhost:3000/auth/token -H 'content-type: application/json' \
    -d "{\"email\":\"$1@example.com\",\"password\":\"local-dev-password\"}" |
    node -pe 'JSON.parse(require("fs").readFileSync(0)).accessToken'
}
CUSTOMER=$(login customer); OWNER=$(login owner1); DRIVER=$(login driver)

curl localhost:3000/orders -H "Authorization: Bearer $CUSTOMER" \
  -H "Idempotency-Key: $(uuidgen)" \
  -H 'content-type: application/json' \
  -d '{"restaurantId":1,"items":[{"dishId":4,"quantity":2}],"deliveryAddress":"1 Example Street, Pune"}'

ORDER='paste the id here'
curl -X POST localhost:3000/orders/$ORDER/payment -H "Authorization: Bearer $CUSTOMER"
# Open the checkoutUrl in a browser and press Pay (needs npm run provider). Then:
curl -X POST localhost:3000/restaurants/1/orders/$ORDER/accept -H "Authorization: Bearer $OWNER"
curl -X POST localhost:3000/restaurants/1/orders/$ORDER/ready -H "Authorization: Bearer $OWNER"
curl -X POST localhost:3000/deliveries/$ORDER/claim -H "Authorization: Bearer $DRIVER"
curl -X POST localhost:3000/deliveries/$ORDER/pick-up -H "Authorization: Bearer $DRIVER"
curl -X POST localhost:3000/deliveries/$ORDER/deliver -H "Authorization: Bearer $DRIVER"
```

The seed also adds one `paid`, one `accepted` and one `ready` order. If the app keeps running, the `paid` one is cancelled after 10 minutes, and the admin gets an email about the `ready` one after 30. `JOBS=off` prevents both.

### Live updates

An app can hear about every change of an order at once, usually within a second. Anyone who is logged in can keep a connection open with a [Socket.IO](https://socket.io/docs/v4/client-api/) client, on the same port as the API:

```js
const socket = io('http://localhost:3000', {
  transports: ['websocket'],
  auth: (send) => send({ token: accessToken }), // asked again for each connection
});
socket.on('connect', () => loadOrder()); // GET /orders/:id, for what was missed
socket.on('order.changed', ({ orderId, status, changedAt }) => { /* ... */ });
```

- The customer, the restaurant's owner and the driver of an order get its updates, and nobody else.
- An update is a hint, not a promise: one can get lost while the connection is down, or arrive twice or late. So ask for the order after each `connect`, and ignore an update whose `changedAt` is older than what you show.
- Several instances of the app pass updates to each other through Redis, so it doesn't matter which one a client is connected to.
- Without a valid token, the client gets `connect_error` with the message `Unauthorized`.
- The connection ends when the access token expires, after 15 minutes. The client then gets `disconnect` with the reason `io server disconnect`: get a new token with `POST /auth/token/refresh`, and call `socket.connect()`.
- Clients only listen. A message over 1 KB ends the connection.

### Push notifications

A push reaches a phone when the app is closed. With `PUSH=log` (default) the app only writes a line in its log. With `PUSH=fcm` it sends through Firebase Cloud Messaging.

| Change | Who gets a push |
|---|---|
| Paid | the restaurant's owner |
| Accepted, rejected, picked up, delivered, or cancelled by itself | the customer |
| Cancelled by the customer, or ready | nobody |

What an app has to do:

- Call `POST /me/devices` after each login and at each start, with the [installation ID](https://firebase.google.com/docs/cloud-messaging/web/get-started) from Firebase as `token`. The same token always gives the same `id`.
- Call `DELETE /me/devices/:id` **before** it logs out. Otherwise the phone still gets pushes until somebody else logs in on it.

A device belongs to one user: the last one who registered it. Each user keeps the 10 devices seen last. Each device has its own job in the queue, tried 5 times in about 2.5 minutes. A push that is more than 10 minutes late, or about a status the order no longer has, isn't sent. Firebase drops a push that can't reach the phone for 10 minutes.

**To send real ones**, you need a Firebase project (the free Spark plan is enough):

1. In the [Firebase console](https://console.firebase.google.com), open **Project settings → General**, and add a web app (the `</>` button) without Firebase Hosting. Copy four values into `.env`: `apiKey` to `FIREBASE_WEB_API_KEY`, `projectId` to `FIREBASE_WEB_PROJECT_ID`, `messagingSenderId` to `FIREBASE_WEB_SENDER_ID` and `appId` to `FIREBASE_WEB_APP_ID`.
2. In **Project settings → Cloud Messaging → Web Push certificates**, generate a key pair. Copy the public key to `FIREBASE_WEB_PUSH_KEY`.
3. In **Project settings → Service accounts**, generate a new private key. **This file is a secret:** whoever has it can send pushes as you. Keep it outside this project, never share it, and put its path in `GOOGLE_APPLICATION_CREDENTIALS`.
4. Set `PUSH=fcm`, and restart the app.

**The test page** shows live updates and receives pushes. Run `npm run test-page` next to the app, open <http://localhost:4200>, log in and press **Turn on push**. Then close the tab, but keep the browser open, and accept an order as described above: the notification comes from the browser. If nothing appears, check that your computer lets the browser show notifications.

### Calls from web pages (CORS)

A browser lets a page from another address read our answers only when `CORS_ORIGINS` names that address. It protects people who use a browser, not the API: `curl` and phone apps don't ask.

### When Redis is down

The app starts and answers without Redis:

| Part | Without Redis |
|---|---|
| Menus | Come from the database, about 0.2 seconds slower |
| Orders, payments, refunds | Work as always |
| Emails | Wait in PostgreSQL, and are sent when Redis is back. After more than about 2.5 hours, it can take another hour |
| Pushes | Sent when Redis is back, if they are at most 10 minutes late |
| Late orders, admin alerts, cleanup | Wait until Redis is back |
| Live updates | With one instance: work, but can come some seconds later. With several: some don't arrive, and aren't sent later |

Redis never holds the only copy of an order or a payment. If all its data is lost, the emails and pushes in the queue at that moment are lost too. The app checks every minute that its scheduled jobs are still there, and saves them again.

### When S3 or Firebase is down

The app starts and takes orders without them:

| Part | Without S3 | Without Firebase |
|---|---|---|
| Orders, payments, live updates, emails | Work. A refund, live update or email can come some seconds later | Work as always |
| Menus | Work; the pictures in them may not load | Work as always |
| A new photo | Answers 503, and the dish keeps its old photo | Works as always |
| Pushes | Work as always | Tried 5 times in about 2.5 minutes, then dropped |

An old photo that can't be deleted is tried again for about 2.5 to 5 hours. After that its file stays in S3: nobody sees it, but it takes space.

### Payments and refunds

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

The card number never reaches us. When a paid order is cancelled or rejected, the refund is saved in the same transaction and sent right after. A payment that arrives too late, or with the wrong amount, is refunded too.

To see a refund, place and pay an order as above, but don't accept it. Then:

```bash
curl -X POST localhost:3000/orders/$ORDER/cancel -H "Authorization: Bearer $CUSTOMER"
curl localhost:3000/orders/$ORDER/payments -H "Authorization: Bearer $CUSTOMER"
```

The payment is `refund_pending`, and about a second later `refunded`.

**When the provider doesn't answer:** pay another order, then freeze the provider with Ctrl+Z in its terminal. Cancelling still answers at once, and the payment stays `refund_pending`. Type `fg` to wake the provider up, and the refund arrives at the next try. Don't stop it with Ctrl+C: it forgets its payments, and a real provider doesn't.

**When the provider refuses:** reject the seeded `paid` order. The fake provider doesn't know its payment, so an admin finds it in the list:

```bash
ADMIN=$(login admin)
curl -X POST localhost:3000/restaurants/1/orders/1/reject -H "Authorization: Bearer $OWNER"
curl localhost:3000/admin/failed-refunds -H "Authorization: Bearer $ADMIN"
curl -X POST localhost:3000/admin/failed-refunds/PASTE_ID_HERE/retry -H "Authorization: Bearer $ADMIN"
```

Here a retry fails again. After a real outage, it works.

### List restaurants

```bash
curl 'localhost:3000/restaurants?city=pune&limit=10'
```

```json
{
  "items": [{ "id": 1, "name": "Pune Kitchen 1", "city": "Pune" }],
  "nextCursor": 10
}
```

(`items` is shortened here.) All parameters are optional:

| Parameter | Meaning |
|---|---|
| `city` | Only this city; upper or lower case doesn't matter |
| `limit` | Restaurants per page, 1 to 50 (default 20) |
| `after` | The previous page's `nextCursor` |

`nextCursor` is `null` on the last page.

### Show a menu

```bash
curl 'localhost:3000/restaurants/1/menu'
```

```json
{
  "restaurant": { "id": 1, "name": "Pune Kitchen 1", "city": "Pune" },
  "dishes": [
    { "id": 1, "name": "Butter Naan", "pricePaise": 4500, "isAvailable": true, "quantity": null }
  ]
}
```

(`dishes` is shortened here.) Prices are in paise: `4500` is ₹45.00. A restaurant that is missing or not approved yet answers 404.

Redis keeps each menu for 60 seconds, so most requests don't need the database. A change to the menu, or an order for a limited dish, deletes the copy, so customers see it at once. In the worst case, such as Redis failing at that moment, a menu is up to 60 seconds old. Orders never use the copy. If Redis is down, menus come from the database. To look inside:

```bash
docker compose exec redis redis-cli --scan --pattern 'menu:*'
```

### Photos of dishes

```bash
curl -X PUT localhost:3000/restaurants/1/dishes/1/photo \
  -H "Authorization: Bearer $TOKEN" -F photo=@naan.jpg
```

The answer is the dish with its `photoUrl`. The type comes from the first bytes of the file, not from its name. The app then makes a new image out of it: WebP, at most 1200 pixels wide or high, and without hidden data such as the place where it was taken. A broken image, or one with more than 50 million pixels, answers 400. Each instance works on one photo at a time; when 10 are waiting, the next one answers 503. The new image goes to S3, and browsers fetch it straight from there, not from the app.

A new photo always gets a new address, so browsers may keep each one for a year. The old file is deleted 5 minutes later. The same happens to a file that no dish uses because something failed during the upload.

Photos are public: anybody with the address can see them. When S3 is down, uploads answer 503 and everything else works.

## Tests

```bash
npm test            # unit tests
npm run test:e2e    # the real app with a test database; needs npm run db:up
```

The e2e tests use their own database, `food_delivery_test`, so your data is safe.

## Changing the tables

Edit `src/db/schema.ts`, then:

```bash
npm run db:generate   # write the SQL migration into drizzle/
npm run db:migrate    # apply it
```
