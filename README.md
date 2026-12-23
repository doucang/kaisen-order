# kaisen-order

Online ordering for a fresh-seafood shop: same-day orders from today's stock and
pre-orders against a limited arrival, pickup or courier delivery (Lalamove),
paid online, with a phone-sized back office for staff.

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

The sample PINs are for a private machine only. The owner changes PINs under
设置 → 登录密码; a site reachable from the internet must start with
`SEED_OWNER_PIN` set instead.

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
| `SEED_OWNER_PIN` | PIN given to the sample owner when the sample store is first created. Set it on anything reachable from the internet. |
| `DELIVERY_PROVIDER` | Defaults to `mock`: no driver is sent and nothing is charged. `lalamove` books real couriers. |
| `LALAMOVE_API_KEY`, `LALAMOVE_API_SECRET` | From the Lalamove Partner Portal. Needed when `DELIVERY_PROVIDER=lalamove`. |
| `LALAMOVE_ENV` | `production` for live orders. Anything else uses Lalamove's sandbox. |
| `LALAMOVE_MARKET` | Defaults to `MY`. |
| `ALLOWED_ORIGINS` | Comma-separated hosts of a reverse proxy or tunnel in front of the site. Set before `npm run build`. |
| `MOCK_PAYMENT_SECRET` | Signs test-mode payment notifications. |
| `GOOGLE_MAPS_BROWSER_KEY` | Optional. Turns the delivery address into a Google address search with a map pin. Read at request time, so a restart is enough. Restrict the key on Google's side to this site's addresses and to Maps JavaScript API, Places API (New) and Geocoding API. Unset: the address is typed by hand and the customer shares the phone's location for the pin. |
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
- Cash is off by default. Where a store turns it on, cash orders take no stock
  until staff confirm them, and cash received is recorded with who took it and when.
- Payments are rows of their own: an order can have several charges and refunds.
  Refunds are negative rows with a reason, and never more than was received.
- A payment company is one file implementing `PaymentProvider`
  (`src/payments/provider.ts`). `src/payments/mock.ts` is the test-mode one:
  its payment page has "succeed" and "fail" buttons and goes through the same
  webhook code a real provider will. No real provider is wired up yet.

## How delivery works

- Deliveries go by courier. The customer pins the address (Google address
  search, or the phone's own location), and the checkout shows the courier's
  price for that pin. The server asks again when the order is placed and
  refuses to charge a fee other than the one shown.
- Addresses beyond the store's limit (20 km unless changed) are refused, with
  pickup offered instead.
- Staff call the courier when the order is packed: one button per order, or one
  for a whole time slot. The price is asked again at that moment and paid by the
  store from its courier wallet; the day close sets it against the fee the
  customer paid.
- The order follows the driver. Collected means out for delivery, delivered
  means completed. A driver who drops out leaves the order packed, flagged for
  staff to call again. Changes arrive at `/api/delivery/webhook/<provider>` and
  are also read back whenever the staff page refreshes.
- A courier company is one file implementing `CourierProvider`
  (`src/delivery/provider.ts`). `src/delivery/mock.ts` prices by distance and
  sends nobody; its page at `/delivery/mock/<ref>` plays the driver.
  `src/delivery/lalamove.ts` is written from Lalamove's v3 documentation and
  **has not been run against an account yet**: check it in the sandbox first.
  Set the webhook address in the Partner Portal to
  `https://<site>/api/delivery/webhook/lalamove`.
- Cash, fixed fees per postcode zone and delivering without a courier are still
  in the code and off by default (设置 → 配送).

## Layout

```
src/core        order rules, stock, courier bookings, catalogue, reports, time, staff sessions
src/payments    provider interface, test-mode provider, webhook entry point
src/delivery    courier interface, stand-in courier, Lalamove
src/db          schema, database handle, sample data
src/app/[store] customer menu, checkout, order page
src/app/admin   staff back office (orders, kitchen list, day close, settings)
src/app/pay     test-mode payment page
src/app/delivery  stand-in driver page
tests           vitest
```

## Not built yet

- A real payment company (waiting on the choice of provider).
- Dine-in and counter ordering, receipt printing.
- A Lalamove account: the integration is untested against the real service, and the
  vehicle keys for Malaysia should be checked against `GET /v3/cities`.
- Delivery photo shown on the order page, automatic WhatsApp messages.
- Charging the customer for a second delivery after a failed one (arranged by hand today).
- Editing an order's items after it is placed, product photo upload, adding and
  removing staff, product option editing (options are set in sample data).
- Sign-in throttling is per server process and there is no rate limit on
  placing orders.
