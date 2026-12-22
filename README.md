# kaisen-order

Online ordering for a fresh-seafood shop: same-day orders from today's stock and
pre-orders against a limited arrival, pickup or own-driver delivery, online
payment or cash, with a phone-sized back office for staff and a driver page.

One order model serves every entrance. `channel` is `preorder` or `sameday`
today; `dinein` and `counter` (table number, pay-before or pay-after) are
already in the schema for the physical store. Every record carries `store_id`,
so a second shop is a new row and a new `/slug`, not a new deployment.

## Run it

```bash
npm install
npm run dev        # http://localhost:3000
```

With no configuration the app keeps an embedded Postgres (PGlite) in `.data/`
and fills it with a sample store at `/kaisen`. Sample names, prices, limits,
time slots, zones and photos are placeholders.

| Page | Path | Sample sign-in |
| --- | --- | --- |
| Customer menu and checkout (中文 / English) | `/kaisen`, `/kaisen?lang=en` | none |
| Staff back office | `/admin` | PIN `1234` (owner) |
| Driver | `/driver` | PIN `5678` |

The sample PINs are for a private machine only. The owner changes PINs under
设置 → 登录密码; a site reachable from the internet must start with
`SEED_OWNER_PIN` and `SEED_DRIVER_PIN` set instead.

```bash
npm test           # order, payment, stock and report rules against an in-memory database
npm run lint
npm run build
```

## Configuration

| Variable | Meaning |
| --- | --- |
| `DATABASE_URL` | Postgres connection string. Unset: embedded database in `.data/`, with sample data. |
| `SESSION_SECRET` | Signs staff sessions. Required when `DATABASE_URL` is set. |
| `PAYMENT_PROVIDER` | Defaults to `mock` (test mode). |
| `SEED_OWNER_PIN`, `SEED_DRIVER_PIN` | PINs given to the sample owner and driver when the sample store is first created. Set both on anything reachable from the internet. |
| `ALLOWED_ORIGINS` | Comma-separated hosts of a reverse proxy or tunnel in front of the site. Set before `npm run build`. |
| `MOCK_PAYMENT_SECRET` | Signs test-mode payment notifications. |
| `GOOGLE_MAPS_BROWSER_KEY` | Optional. Turns the delivery address into a Google address search with a map pin. Read at request time, so a restart is enough. Restrict the key on Google's side to this site's addresses and to Maps JavaScript API, Places API (New) and Geocoding API. Unset: the address is typed by hand. |
| `GOOGLE_MAPS_MAP_ID` | Optional map style id for the pin map. Unset: Google's demo map id. |

Migrations in `drizzle/` are applied on start. After changing
`src/db/schema.ts`, run `npm run db:generate`.

## How money is handled

- The site never touches card or bank details. It opens a bill with the payment
  company, sends the customer to that company's page, and marks the order paid
  only when the company notifies `/api/payments/webhook/<provider>` with a valid
  signature and the billed amount. The browser returning to the site proves nothing.
- A notification is applied once, however many times it is delivered.
- Online orders hold their stock for `holdMinutes`, then release it. Money that
  arrives after that either re-takes the stock or flags the order `refund_due`.
- Cash orders take no stock until staff confirm them. Cash received is recorded
  with who took it and when.
- Payments are rows of their own: an order can have several charges and refunds.
  Refunds are negative rows with a reason, and never more than was received.
- A payment company is one file implementing `PaymentProvider`
  (`src/payments/provider.ts`). `src/payments/mock.ts` is the test-mode one:
  its payment page has "succeed" and "fail" buttons and goes through the same
  webhook code a real provider will. No real provider is wired up yet.

## Layout

```
src/core        order rules, stock, catalogue, reports, time, staff sessions
src/payments    provider interface, test-mode provider, webhook entry point
src/db          schema, database handle, sample data
src/app/[store] customer menu, checkout, order page
src/app/admin   staff back office (orders, kitchen list, day close, settings)
src/app/driver  delivery runs
src/app/pay     test-mode payment page
tests           vitest
```

## Not built yet

- A real payment company (waiting on the choice of provider).
- Dine-in and counter ordering, receipt printing.
- Delivery photo upload, courier (Lalamove) booking, automatic WhatsApp messages.
- Editing an order's items after it is placed, product photo upload, adding and
  removing staff, product option editing (options are set in sample data).
- Sign-in throttling is per server process and there is no rate limit on
  placing orders.
