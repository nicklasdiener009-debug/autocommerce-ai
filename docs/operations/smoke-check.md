# Staging smoke check

Status: draft
Owner: lead

`scripts/ops/smoke.py` checks a running staging or local stack from outside with one command. It sends no payment and no mail, and creates at most one empty cart (`--no-cart` skips that). For the full boot-from-scratch proof use [staging_smoke.sh](staging-bootstrap.md) instead.

```
python3 scripts/ops/smoke.py --backend http://127.0.0.1:9000 --storefront http://127.0.0.1:8000 --key <publishable key>
```

Options: `--region-id` (default: first region), `--expect-indexing` (flip the robots and sitemap checks for a launched store), `--no-cart`.

| Check | Passes when |
|---|---|
| backend `/health`, `/ready` | `OK`; 200 with `ready:true` and every check `ok` or `skipped` |
| store products list | key accepted, list not empty |
| storefront config | `/store/ac/storefront-config` returns a config for the key |
| cart create | `POST /store/carts` returns a cart id |
| legal pages | all seven `/nl/legal/<page>` return 200 |
| HSTS | absent, or present without `includeSubDomains` (owner decision) |
| robots / sitemap | indexing off by default: `Disallow: /`, sitemap without `<loc>` |

Exit code 0 means all passed. Parser unit tests: `python3 -m unittest scripts/tests/test_smoke.py`.
