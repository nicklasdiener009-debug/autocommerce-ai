# Daily ops digest

Status: active (B166-03)
Owner: operations

One command writes a markdown digest and one verdict line, `GREEN`, `YELLOW` or `RED`. It is read-only: the only network call is `GET` against the local backend admin API (loopback hosts only; any other host is refused). It never writes to the backend, deletes or sends anything.

```
export AC_ADMIN_TOKEN=...   # admin bearer token, by name only, never in a file
scripts/ops/daily-digest --out /var/tmp/digest.md \
  --backup-dir /var/backups/ac --recon-file /var/tmp/recon.json \
  --log-file /var/log/ac/backend.log --oss-sales-eur 1234
cat /var/tmp/digest.md.status   # GREEN | YELLOW | RED
```

Exit code: 0 GREEN, 1 YELLOW, 2 RED. Add `--store-id` to scope the API counts to one store.

| Item | Source | YELLOW | RED |
|---|---|---|---|
| Open exceptions | `GET /admin/ac/exceptions?status=open` | 1 or more | 10 or more |
| Open stock holds | `GET /admin/ac/suppliers/stock-holds?status=open` | 1 or more | none |
| Pending approvals | `GET /admin/ac/approvals?status=pending` | 1 or more | none |
| Failed webhooks | `--log-file` lines (`webhook.rejected`, `lookup_failed`, `dedupe_unavailable`, `payment.orphaned`) | none | 1 or more |
| Ledger reconciliation | `--recon-file`, the saved JSON result of a recon-v1 run | result older than 26 h | any discrepancy |
| Newest backup | newest file in `--backup-dir` | older than 26 h | older than 50 h |
| OSS sales | `--oss-sales-eur`, cross-border B2C sales this year | 80% of EUR 10000 | EUR 10000 or more |
| Support inbox | `GET /admin/ac/support/queue` | queue length | none |

An item that cannot be read (API down, file missing, option not given) shows `unknown` and counts as YELLOW, so silence is never green.

Notes: the reconciliation run itself is a POST (`/admin/ac/finance/reconciliations`) and is deliberately not triggered here; save its result to a file and pass it in. Delivery of the digest (mail, chat) is the owner's decision. Tests: `python3 -m unittest scripts/tests/test_daily_digest.py`.

Webhook failures count only log lines from the last 24 h (lines without a timestamp are counted). Support/exception counts need a `count` key from the API; a full page without it shows as unknown.
