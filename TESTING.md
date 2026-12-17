# Marmoset Hub — Testing and Go-Live Guide

## Automated tests

```bash
npm install
npm test          # 93 unit tests, about 1.5 seconds
npm run verify    # typecheck + tests + production build
```

The suite covers the parts of the engine where a mistake is silent — where
the code runs happily and produces the wrong number or the wrong words.

| File | What it protects |
|---|---|
| `tests/gravity-forms-mapper.test.ts` | Every field ID against the real form export. Choice values that are codes rather than labels. Repeating sections (2 tanks, 5 pipe runs, 4 kerb pits). |
| `tests/validator.test.ts` | The $20,000 threshold for bank transfer and cheque, required fields, all three consent checkboxes. |
| `tests/xero-mapper.test.ts` | Invoice reconciliation — the invoice total must equal the quote total on every fixture, including a coupon order. |
| `tests/servicem8-mapper.test.ts` | The job description a field crew actually reads: specs, materials, site access, hydraulic engineer. |

Test fixtures live in `tests/fixtures/gravity-forms.ts` and use real field IDs
and choice values taken from `gravityforms-export-2026-02-22.json`. If the form
changes, update the fixtures first — the tests will then tell you what else
needs to change.

### The tests are meaningful, not decorative

Each was checked by breaking the code on purpose and confirming the suite went
red. Removing the coupon discount line fails 3 tests. Disabling the area
loading lookup fails 6.

---

## Before the first live order

### 1. Run migration 002 in Supabase

`supabase/migrations/002_integration_tokens.sql` creates the table that holds
the Xero token pair. Without it the Xero sync cannot refresh and will stop
working 30 minutes after each manual token update.

Supabase dashboard → SQL Editor → paste the file → Run.

### 2. Generate the Xero tokens

```bash
cd "/Users/phillipdean/Documents/Claude Projects/Marmoset Hub"
XERO_CLIENT_ID=your-id XERO_CLIENT_SECRET=your-secret node xero-get-tokens.mjs
```

Add `XERO_ACCESS_TOKEN`, `XERO_REFRESH_TOKEN` and `XERO_TENANT_ID` to Vercel.

These three seed the token store on first use. After that the engine refreshes
the access token by itself and keeps the rotating refresh token in Supabase, so
the 30 minute expiry no longer matters.

### 3. Check the configuration

```
GET https://marmoset-ifm-1.vercel.app/api/health?secret=YOUR_GF_WEBHOOK_SECRET&deep=1
```

This reports every missing environment variable, proves the database and token
store are reachable, confirms the Xero connection works, and lists the chart of
accounts so you can check the revenue and bank account codes.

If `revenueAccount` or `bankAccount` comes back `NOT FOUND`, pick the right code
from the lists in the same response and set `XERO_REVENUE_ACCOUNT_CODE` and
`XERO_BANK_ACCOUNT_CODE` in Vercel. No code change needed.

### 4. Confirm the Gravity Forms eWAY feed

The engine does not charge cards. It verifies a charge the Gravity Forms eWAY
add-on has already made, using the `transaction_id` written onto the entry.

In WordPress: Forms → Stormwater Services Order Form V1 → Settings → eWAY.
There must be an active feed. Submit a test entry and confirm the entry detail
page shows a transaction ID and a payment status of Paid.

If there is no feed, credit card orders will be recorded as `payment_failed`
with a clear message, and no job or invoice will be created.

### 5. Add the webhook

Forms → Stormwater Services Order Form V1 → Settings → Webhooks → Add New:

- **Request URL:** `https://marmoset-ifm-1.vercel.app/api/webhooks/gravity-forms?secret=YOUR_GF_WEBHOOK_SECRET`
- **Request method:** POST
- **Request format:** JSON
- **Enabled:** Yes

---

## Live test — credit card

1. Submit an order under $20,000 paying by credit card.
2. Check in this order:

| Where | Expected |
|---|---|
| Vercel → Functions logs | `Payment verified`, `ServiceM8 job created`, `Xero invoice created` |
| Supabase `orders` | One row, status `completed` |
| Supabase `sync_logs` | One row per API call with full request and response |
| ServiceM8 | New company and job, description showing specs and materials |
| Xero | Contact, AUTHORISED invoice, payment recorded against it |

3. Confirm the Xero invoice total matches the amount eWAY charged, to the cent.

### Cleaning up test data

```sql
-- Supabase: cascades to payments, jobs, invoices and sync_logs
DELETE FROM orders WHERE unique_code = 'SW###';
```

Delete the ServiceM8 job and company, and void the Xero invoice, by hand.

---

## Live test — bank transfer

Only available at $20,000 and over.

1. Submit an order of $20,000 or more choosing Bank Transfer.
2. Expected straight away:
   - Supabase order status `payment_pending`
   - Xero: contact plus a **DRAFT** invoice
   - ServiceM8: **nothing yet** — this is correct, the job is held
3. Confirm the payment:

```bash
curl -X POST "https://marmoset-ifm-1.vercel.app/api/webhooks/eway?secret=YOUR_GF_WEBHOOK_SECRET" \
  -H "Content-Type: application/json" \
  -d '{"unique_code":"SW###","reference":"CBA transfer 21 Aug"}'
```

4. Expected after confirmation:
   - ServiceM8 job created
   - Xero invoice moved DRAFT → AUTHORISED with the payment recorded
   - Supabase order status `completed`

---

## Retrying a failed sync

```bash
curl -X POST "https://marmoset-ifm-1.vercel.app/api/retry/ORDER_UUID?service=servicem8&secret=YOUR_GF_WEBHOOK_SECRET"
curl -X POST "https://marmoset-ifm-1.vercel.app/api/retry/ORDER_UUID?service=xero&secret=YOUR_GF_WEBHOOK_SECRET"
```

A ServiceM8 retry is refused while the payment is unconfirmed, so a job can
never exist before the money does.

---

## Known limitation to check on the live form

The exported form has **no conditional logic on field 84** (payment method), so
Bank Transfer and Cheque appear to every customer regardless of the order total.
The server rejects them under $20,000 with a clear error, but the customer only
finds out after submitting.

Worth adding conditional logic on field 84 in Gravity Forms so the options are
hidden below the threshold. Check the live form — the export is from
February 2026 and may be out of date.
