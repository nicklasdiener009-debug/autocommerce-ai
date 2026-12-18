# Monthly accountant export

Status: proposed (B135-01)
Owner: CEO

Per store and month, as a zip (`GET /admin/ac/finance/accountant-export.zip?store_id=<id>&month=YYYY-MM`, admin only, no-store) or as files (`pnpm --filter @autocommerce/backend accountant:export <store_id> <YYYY-MM> <out_dir>`). Files: `entries.csv`, `refunds.csv`, `ledger-totals.csv` (per kind, status and currency, plus a `reconciliation` row per currency and a `check` line that must say OK), `invoices.csv`, `credit-notes.csv`, `vat-by-country.csv` (header only until the VAT stack, task/B119-04-eu-vat-oss, is merged; the VAT file already has the OSS columns), `manifest.txt`. Amounts are signed integer minor units; the period is UTC and half-open; no personal data. The export is capped like the ledger CSV export (10000 entries). The ledger is not an accounting system: the accountant still checks it against Stripe payouts.
