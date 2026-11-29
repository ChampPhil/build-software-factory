# Ledgerly

Invoices and card payments for small studios. Next.js (App Router), Postgres,
next-auth (email and password), Stripe Checkout, and Resend for email.

## Local development

```bash
cp .env.example .env          # then fill in your own test-mode keys
docker compose up -d db
npm ci
npm run db:reset              # migrations + demo data
npm run dev                   # http://localhost:3000
```

Sign in as `alice@acme.test` / `ledgerly-demo-pass` (seeded demo user).

## Main flows

1. **Sign in** at `/login`. Wrong passwords show an error and do not sign in.
2. **Dashboard** at `/dashboard`: what is outstanding and how many invoices are overdue.
3. **Invoices** at `/invoices`: every invoice, and **Export N invoices as CSV**, which
   downloads only sent and paid invoices.
4. **Send a draft** from `/invoices/<id>`: marks it sent and emails the customer
   (printed to the server log when `EMAIL_TRANSPORT=log`).
5. **Pay with card** on a sent invoice: redirects to Stripe Checkout. Stripe calls
   `/api/webhooks/stripe` when it completes, and the invoice becomes paid.
6. **Billing settings** at `/settings/billing`: shows whether Stripe is connected,
   from the publishable key baked into the browser bundle at build time.

`/api/health` answers 200 when the database is reachable.

## Tests

```bash
npm test                      # unit tests; repository tests run when DATABASE_URL is set
npm run typecheck
npm run lint
```
