# Food delivery API

The backend of a food delivery app, built with NestJS and PostgreSQL to learn backend development one phase at a time.

**Phase 1, done:** customers can browse approved restaurants and their menus. Login, orders, payments and deployment come in later phases, described in the [design](docs/superpowers/specs/2026-12-28-food-delivery-design.md).

## First-time setup

You need Node.js and Docker.

```bash
cp -n .env.example .env   # your settings; -n keeps an existing .env
npm install
npm run db:up             # start PostgreSQL in Docker, on port 5433
npm run db:migrate        # create the tables
npm run db:seed           # delete all data, then add example data
npm run start:dev         # http://localhost:3000
```

If the app stops at startup, the error names the setting that is missing or wrong in `.env`.

`npm run db:down` stops the database and keeps its data.

## Endpoints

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
    { "id": 1, "name": "Butter Naan", "pricePaise": 4500, "isAvailable": true }
  ]
}
```

(`dishes` is shortened here.) Prices are in paise: `4500` is ₹45.00. A restaurant that is missing or not approved yet answers 404.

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
