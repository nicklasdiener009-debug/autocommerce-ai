# Production defaults and tuning limits

Status: proposed
Owner: CEO (B167-05); the owner approves only the go-live switches

Every env-driven limit, lock, cache and sweep in `apps/backend`, with its code default, the value to run in production and the risk if it is wrong. `python3 -I scripts/ops/preflight.py ENV_FILE` ([go-live checklist](go-live-checklist.md)) BLOCKs or WARNs on the unsafe values marked below; it never prints a value. Unset means the code default. A variable that is not a whole number of at least 1 is ignored and the default is used (`envInt`, `apps/backend/src/lib/rate-limit/index.ts`), so a typo never makes a limit stricter or looser silently, but it also does nothing: the preflight WARNs.

There is no `START_EMAIL_RATE_LIMIT`. The nearest per-address limits are `SELF_SERVICE_EMAIL_RATE_LIMIT` and `SUPPORT_CONTACT_EMAIL_RATE_LIMIT`; checkout start is limited per cart and per IP (`START_RATE_LIMIT`, `START_IP_RATE_LIMIT`). The cart lock for checkout start (`cartLockKey`) uses Medusa's locking module with no env setting.

## Sweeps and schedules (must be on)

| Variable | Default | Production | Risk if wrong | Preflight |
|---|---|---|---|---|
| `ORDER_OPS_SCHEDULE` | off | `on` | Order-ops and supplier-order sweeps do not run: paid orders are never placed with the supplier or settled | BLOCK unless `on` |
| `POST_PURCHASE_SCHEDULE` | off | `on` | Refund reconcile sweep does not run: refunds stay unconfirmed | BLOCK unless `on` |
| `MEDUSA_WORKER_MODE` | n/a | `shared` or a `worker` instance | `server` runs no jobs at all | BLOCK/WARN (existing) |
| `COMMERCE_CEO_SCHEDULE`, `OWNER_DIGEST_SCHEDULE` | off | off until the owner wants them | They only write records; on without a mail setup is noise | none |
| `DATA_RETENTION` | off | `dry` first, `on` after review | `on` deletes data for real | WARN when `on` |
| `SUPPORT_INTAKE_SWEEP`, `FINANCE_LEDGER_BACKFILL` | off | per runbook | Support mail not ingested / ledger gaps | none |

Job cron times are fixed in `apps/backend/src/jobs/*.ts` (order-ops and supplier-order every minute, refund reconcile every 5 minutes); there is no env override. Job leases: `JOB_TTL_MS` 5 min (`workflows/order-ops/jobs.ts`), catalogue import lock 300 s, supplier sync lock 300 s: crash recovery waits for these, do not raise them.

## Locks and settle windows

| Variable | Default | Production | Risk if wrong | Preflight |
|---|---|---|---|---|
| `ORDER_LOCK_LEASE_SECONDS` | 60 | 60 | Under about 20 s the lease can expire while a refund or cancel still runs: two money steps on one order. Very long: a crashed holder blocks the order | BLOCK outside 20..600 |
| `ORDER_LOCK_WAIT_SECONDS` | 20 | 20 | Short: spurious `order_busy` 409. Long: requests pile up | WARN outside 1..60 |
| `ORDER_LOCK_MAX_HOLD_SECONDS` | 180 | 180 | Short: guard drops the lock mid-operation. Long: slow recovery | WARN outside 30..900 |
| `GUEST_CUSTOMER_LOCK_WAIT_SECONDS` | 3 | 3 | Guest checkout 409 under double clicks | none |
| `GUEST_CUSTOMER_LOCK_MAX_HOLD_SECONDS` | 60 | 60 | As above, per guest customer | WARN outside 10..300 |
| `SUPPLIER_RECONCILE_SETTLE_MS` | 900000 (15 min) | 900000 | Under 10 min an order still in flight can look lost and be placed twice (double buy). 0 disables the protection | BLOCK outside 10 min..24 h |
| `REFUND_RECONCILE_SETTLE_MS` | 900000 | 900000 | The code ignores values under 10 min (outside tests); a typo is silently the default | WARN outside 10 min..7 d |
| `PAYMENT_UNRECONCILED_MINUTES` | 10 | 10 | Status page shows "unreconciled" to a customer too early (panic) or too late | WARN outside 2..120 |
| `PAYMENT_WEBHOOK_DELAY_MS` | 5000 | leave unset | Test knob for Medusa's webhook delay | none |

## Rate limits

All use one fixed window, `RATE_LIMIT_WINDOW_SECONDS` (default 60, capped at 3600 in code because counter keys rotate daily). Without `REDIS_URL` limits are per process, so with more than one instance they multiply; the preflight BLOCKs a missing `REDIS_URL`. `TRUSTED_PROXY_HOPS` must match the real proxy chain or every client shares one IP (BLOCK when missing).

| Variable | Default | Production | Risk if wrong | Preflight |
|---|---|---|---|---|
| `RATE_LIMIT_WINDOW_SECONDS` | 60 | 60 | Under 10 s limits are weak; above 1 h is capped | WARN outside 10..3600 |
| `START_RATE_LIMIT` (per cart) | 10 | 10 | High: payment-session spam. Low: honest retries blocked | WARN outside 3..120 |
| `START_IP_RATE_LIMIT` | 300 | 300 | Low: shared NAT (offices) blocked. High: no ceiling | WARN outside 30..5000 |
| `STATUS_RATE_LIMIT`, `STATUS_REF_RATE_LIMIT` | 30, 10 | same | Order-link guessing if high; polling blocked if low | none |
| `STORE_CART_CREATE_RATE_LIMIT`, `STORE_CART_WRITE_RATE_LIMIT`, `STORE_PROMOTION_RATE_LIMIT` | 30, 300, 10 | same | Cart spam / promotion-code guessing if high | none |
| `AUTH_IP_RATE_LIMIT`, `AUTH_IDENTIFIER_IP_RATE_LIMIT`, `AUTH_IDENTIFIER_RATE_LIMIT` | 30, 10, 50 | same | Credential stuffing if high; admin lock-out if low | none |
| `SELF_SERVICE_EMAIL_RATE_LIMIT` | 3 | 3 | High: mail bombing a customer address with our mails | WARN outside 1..10 |
| `SELF_SERVICE_IP_RATE_LIMIT`, `SELF_SERVICE_ORDER_RATE_LIMIT`, `SELF_SERVICE_PROOF_EMAIL_RATE_LIMIT`, `SELF_SERVICE_STORE_PROOF_RATE_LIMIT` | 20, 5, 10, 300 | same | Order enumeration if high | none |
| `SELF_SERVICE_SIGNUP_COOLDOWN_SECONDS` | 86400 | 86400 | Short: repeated sign-up mails | WARN outside 1 h..7 d |
| `SUPPORT_CONTACT_EMAIL_RATE_LIMIT`, `SUPPORT_CONTACT_IP_RATE_LIMIT`, `SUPPORT_CONTACT_STORE_RATE_LIMIT` | 3, 10, 100 | same | Support inbox flooding if high (email limit WARN outside 1..10) | partly |
| `CONSENT_CONFIRM_RATE_LIMIT`, `STOREFRONT_CONFIG_RATE_LIMIT` | 20, 120 | same | Token guessing / config scraping if high | none |
| `READY_RATE_LIMIT`, `*_ADMIN_RATE_LIMIT`, `CATALOGUE_IMPORT_RATE_LIMIT` | 60 (overview 30, import 30) | same | Admin-only; low values lock operators out | none |

## Caches and readiness

| Variable | Default | Production | Risk if wrong | Preflight |
|---|---|---|---|---|
| `STORE_READ_CACHE_TTL_MS` | 10000 | 10000 | 0 turns the cache off (more DB load, still correct). Above 30000 is clamped. Stale prices only until the invalidation subscriber runs | WARN outside 1..30000 |
| `READY_QUEUE_MAX_WAITING` | 1000 | 1000 | Low: readiness flaps and the proxy drops the instance. Very high: never signals overload | WARN outside 10..100000 |
| `PRICING_COST_MAX_AGE_S` | 86400 (24 h) | leave unset | Stale supplier cost allows a sale below margin | none |
| Readiness result reuse `RESULT_TTL_MS` | 2000 (code constant) | n/a | n/a | n/a |

## Fixed in code (no env, listed so nobody looks for a switch)

Order link TTL 90 days (`lib/order-link.ts`); double opt-in token 48 h; approval default TTL 24 h, max 7 days; notification claim lease 120 s; supplier claim lease 120 s; research run lock 30 min.

## Rules

1. Production runs the defaults unless a load test or an incident says otherwise; record the change and the reason in the go-live log.
2. A limit is changed together with its preflight range in `scripts/ops/preflight.py` (`TUNING`) and this table.
3. The preflight values are advice for a first launch, not a proof of load capacity; see [performance-baseline.md](performance-baseline.md).
