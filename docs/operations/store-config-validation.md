# Store config validation

Status: draft (B119-07)
Owner: CEO

Run before go-live with several stores: `python3 -I scripts/ops/validate_store_config.py stores.json --env-file <backend env> [--owner-approved-live]`. It prints names and verdicts only, never env values. Exit 0 = no BLOCK, 1 = BLOCK, 2 = file error. It complements `scripts/ops/preflight.py` ([staging runbook](staging-runbook.md#go-live-preflight-ag-015-22)), which checks secrets and switches.

Per store it checks: unique `store_id`; `payment_mode` (`live` BLOCKs without `--owner-approved-live`); `mail_from` valid (placeholder or shared sender WARN); per market: country, currency and locale agree (NL and DE are EUR, nl-NL and de-DE), `vat_bp` in basis points (WARN when it differs from the D-021 test rates 2100 and 1900, the accountant confirms), shipping in integer cents (WARN when it differs from D-045: NL 495, DE 595, free from 5000; BLOCK on contradictions such as a free-from threshold not above the rate); legal env `<prefix>NAME|ADDRESS|EMAIL` (BLOCK) and `PHONE|VAT_ID|REGISTER|KVK|REPRESENTATIVE` (WARN) when `--env-file` is given.

Example `stores.json`: `{"stores":[{"store_id":"s1","payment_mode":"test","mail_from":"Shop <shop@your-domain.nl>","markets":[{"country":"nl","currency":"eur","locale":"nl-NL","vat_bp":2100,"shipping":{"amount_minor":495,"free_from_minor":5000}}]}]}`.

Tests: `python3 -m unittest scripts.tests.test_validate_store_config`.
