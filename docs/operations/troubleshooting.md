# Troubleshooting: first shopping journey

Status: proposed
Owner: DevOps (AG-002-04)

How to diagnose the failures that the first shopping journey ([contract](../architecture/first-shopping-journey.md)) can hit, locally, in CI and on the future staging VM ([staging design](staging-deployment-design.md)). Each section lists the symptom, the checks in order, and the usual fix. Commands assume the repository root; on staging prefix container commands with `docker compose -f docker-compose.staging.yml`.

Ground rules while diagnosing:
- Never paste secrets, webhook payloads, customer emails or addresses into issues, PRs, chats or logs. Refer to variables by name (`STRIPE_TEST_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `DATABASE_URL`, ...).
- Logs carry IDs only (Stripe event ID, payment session ID, cart ID). Search by those IDs.
- TEST mode only. A key starting `sk_live_` makes the backend refuse to start by design; that is not a bug to work around.
- Do not "fix" payment state by editing database rows. Payment truth comes only from a verified Stripe webhook.

## Quick health overview
| Check | Local command | Healthy result |
|---|---|---|
| Backend up | `curl -s localhost:9000/health` | `OK` |
| Storefront up | `curl -s -o /dev/null -w '%{http_code}' localhost:8000/` | `200` |
| Postgres | `docker compose exec postgres pg_isready -U autocommerce` (or `pg_isready -h 127.0.0.1`) | `accepting connections` |
| Redis | local: `docker compose exec redis redis-cli ping`; staging (password): `docker compose exec redis sh -c 'REDISCLI_AUTH="$(cat /run/secrets/redis_password)" redis-cli ping'` | `PONG` |
| Container health (images) | `docker inspect -f '{{.Name}} {{.State.Health.Status}}' <containers>` | `healthy` |
| Store API with key | `curl -s -H "x-publishable-api-key: $PK" localhost:9000/store/regions` | JSON with `Nederland`, `Deutschland` |

`$PK` is the demo publishable key from the seed output. It is a public value, but still keep it out of tickets for tidiness.

## Backend unavailable
Symptom: storefront shows its error state on every page; `curl localhost:9000/health` fails or hangs.
1. Is the process or container running? `docker ps` / `docker compose ps`; for a container in a restart loop, `docker logs --tail 100 <backend>`.
2. Startup errors in the log, most common first:
   - `refusing to start: live Stripe key` (live-key guard): replace with a `sk_test_` key.
   - `ECONNREFUSED ...:5432` or `...:6379`: see [Database unavailable](#database-unavailable) or [Redis unavailable](#redis-unavailable).
   - `relation ... does not exist` / pending migrations: run `pnpm --filter @autocommerce/backend db:migrate` (image: `docker run --rm --env-file ... <backend-image> npx --no-install medusa db:migrate`). Migrations never run automatically on start.
   - Missing `JWT_SECRET`/`COOKIE_SECRET`/`STORE_CORS`: compare variable names with `apps/backend/.env.example`.
3. Out of memory: `docker inspect -f '{{.State.OOMKilled}}' <backend>` is `true`, or `dmesg` shows the OOM killer. Raise `mem_limit` within the budget in the staging design, or find the leak.
4. Port in use locally: `lsof -i :9000`.

## Database unavailable
Symptom: backend logs `ECONNREFUSED`, `password authentication failed`, `too many connections`, or requests return `500` with `KnexTimeoutError`.
1. `docker compose ps postgres` shows `healthy`? If not, `docker compose logs --tail 50 postgres`.
2. `Could not connect to the database ... SSL configuration issue` (10 s timeout) with a container hostname such as `postgres`: Medusa enables TLS for every host except `localhost`/`127.0.0.1`. Append `?sslmode=disable` to `DATABASE_URL` for a Postgres on the internal Docker network.
3. `DATABASE_URL` host is right for where the backend runs: `127.0.0.1` for a backend on the host, the service name `postgres` for a backend inside the compose network.
4. Credentials: the local password is the throwaway `local-dev-only`; on staging it comes from `secrets/postgres_password` and must match the password inside `DATABASE_URL`.
5. Disk full (`No space left on device` in the Postgres log): `df -h`, `docker system df`. Free space before restarting; never delete the data volume to "fix" it.
6. Connection exhaustion: `docker compose exec postgres psql -U autocommerce -c "select count(*) from pg_stat_activity"`; restart the backend before raising `max_connections`.

## Redis unavailable
Symptom: backend logs `ECONNREFUSED ...:6379` or `MaxRetriesPerRequestError`; checkout hangs; events and workflow steps stop (Redis carries the event bus, workflow engine and locks when `REDIS_URL` is set).
1. `redis-cli -u "$REDIS_URL" ping` (or the container command in the [overview](#quick-health-overview)). `NOAUTH Authentication required` or `WRONGPASS` on staging: the password in `REDIS_URL` (`redis://:<password>@redis:6379`) does not match `secrets/redis_password`.
2. Memory: `redis-cli info memory | grep used_memory_human`. Staging uses `noeviction`, so a full Redis rejects writes (`OOM command not allowed`) rather than silently dropping workflow data. Investigate growth before raising `maxmemory`.
3. After Redis comes back, restart backend and worker so their connections and subscriptions are fresh, then check [Payment pending](#payment-pending-too-long) for carts stuck mid-checkout.

## Stripe unavailable
Symptom: `POST /store/ac/checkout/:cart_id/start` returns `500`/`502`, backend logs a Stripe connection or auth error, no `checkout_url`.
1. Cloud sessions cannot reach `api.stripe.com` by owner choice (D-020). Real Stripe calls happen only in GitHub Actions; in the cloud, use the signed local fixtures instead. This is expected, not an outage.
2. Key present and TEST: `STRIPE_TEST_SECRET_KEY` set and starts `sk_test_` (check the prefix only: `printenv STRIPE_TEST_SECRET_KEY | cut -c1-8`). `401 Invalid API key` means wrong or rotated key; ask the owner to update the GitHub Actions secret.
3. Stripe status: <https://status.stripe.com>. During a Stripe incident, checkout start fails cleanly; nothing is charged and carts are kept. Retry later.
4. Rate limits (`429`) in CI: rerun later; do not loop retries in tests.

## Webhook delivery failure
Symptom: customer paid on Stripe but the return page stays `pending`; Stripe shows failed webhook attempts.
1. Locate the event: Stripe CLI output (`stripe listen`) in CI logs, or the backend log line with the Stripe event ID.
2. `400` from `POST /hooks/payment/stripe-checkout_stripe-checkout`: signature check failed. Causes: wrong `STRIPE_WEBHOOK_SECRET` (each `stripe listen` run prints a new `whsec_` secret; the backend must be started with that one), a proxy that rewrites the body (raw body is required), or a forged call (correct behaviour).
3. Connection refused or timeout: in CI, `stripe listen --forward-to localhost:9000/hooks/payment/stripe-checkout_stripe-checkout` must be running before checkout; on staging Caddy must route `/hooks/*` to the backend and the firewall must allow 443.
4. `200` but nothing happened: check the worker is running (`MEDUSA_WORKER_MODE=worker` container); the server acknowledges, the worker processes. Look for `payment.amount_mismatch` (amount or currency differ from the Medusa session: not paid on purpose) or a duplicate event ID (acknowledged, ignored by design).
5. Recovery: resend the event from Stripe (Dashboard "Resend", or `stripe events resend <event_id>`). Processing is idempotent, so a resend never creates a second order.

## Payment pending too long
Symptom: return page shows "payment being confirmed" past 60 seconds.
1. Card payments in test mode normally confirm within seconds; asynchronous methods can take longer and are confirmed by `checkout.session.async_payment_succeeded`.
2. Check whether a `checkout.session.completed` event exists for the cart (`client_reference_id` = cart ID). None: the customer did not finish on Stripe or the session expired (30 minutes; `checkout.session.expired` maps to `canceled`).
3. Event exists but state still `pending`: follow [Webhook delivery failure](#webhook-delivery-failure).
4. The status route reads the backend, so a page refresh is always safe. Never mark an order paid by hand.

## Invalid cart
Symptom: storefront says the cart was reset, or checkout start returns `400` with `invalid_cart`, `cart_completed`, `item_unavailable`, `no_shipping_method`, `unsupported_country`, `missing_field`, `invalid_email` or `invalid_address`.
1. The `code` field names the rule; the contract lists them ([section 5](../architecture/first-shopping-journey.md#5-guest-checkout-contract)).
2. `invalid_cart`/`cart_completed`: the `ac_cart` cookie points at a deleted or already completed cart. The storefront drops the cookie and starts a new cart; that is the intended recovery.
3. `item_unavailable`: variant out of stock, unpublished, removed from the demo sales channel, or missing an EUR price. Re-run the idempotent seed locally (`pnpm --filter @autocommerce/backend seed:demo`).
4. `unsupported_country`: shipping or billing country differs from the cart region country; the market switcher must update the cart region through the backend.

## Order creation failure
Symptom: payment captured in Stripe, but no order; status route never reaches `paid`.
1. Backend/worker log for the cart ID: errors in `processPaymentWorkflow` or cart completion (inventory reservation failed, cart changed after the session was created, lock timeout).
2. Locks need Redis; if Redis was down during the webhook, resend the event after Redis is back (idempotent).
3. Amount changed after checkout start (item quantity edited in another tab): the webhook is rejected as `payment.amount_mismatch`. The customer must be refunded through Stripe by the owner (refunds need owner approval); record it as an incident.
4. Duplicate orders must never happen; if one appears, stop and report it as a defect with both order display IDs (no customer data).

## Storefront cannot reach the backend
Symptom: storefront pages render the error state; backend is healthy on its own.
1. `NEXT_PUBLIC_MEDUSA_BACKEND_URL` and `NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY` are inlined at build time. An image built with the wrong value must be rebuilt (build args), not just restarted. On staging the storefront reads only `storefront.env`; backend variables are deliberately absent there.
2. Server-side requests from the storefront container need an address it can reach (`http://backend:9000` on the compose network), browser requests need the public URL; check which one failed.
3. CORS: `STORE_CORS` on the backend must list the storefront origin exactly (scheme, host, port). Browser console shows `blocked by CORS policy`.
4. Missing or wrong `x-publishable-api-key`: Store API answers `400`/`401`. The key must belong to the demo sales channel.
5. TLS/proxy on staging: `docker compose logs caddy` for certificate or startup errors; request lines (masked, kept 14 days) are in `docker compose exec caddy sh -c 'cat /var/log/caddy/*.log'`.

## Docker image builds
- `429 Too Many Requests` from Docker Hub: pull through a mirror, e.g. `--build-arg NODE_IMAGE=mirror.gcr.io/library/node:26.13.1-bookworm-slim`, or log in to Docker Hub (free account limit is higher).
- `SELF_SIGNED_CERT_IN_CHAIN` or Google Fonts fetch failures behind a TLS-intercepting proxy: pass the proxy CA as a build secret, `--secret id=extra_ca,src=<ca.crt>`. It is mounted only for the steps that need it and never stored in a layer.
- `exec format error` when running an image: image architecture differs from the host; check `docker image inspect -f '{{.Architecture}}' <image>` and build for the right `--platform`.

## Refunds of returns (B119-08, B125-07)
Symptom: a return-linked refund is refused with `refund_exceeds_return`, `refund_exceeds_captured`, `return_value_required` or `ordered_required`.
1. The cap of a return-linked refund is in the 409 `details` (`lines_minor`, `shipping_minor`, `max_minor`). Shipping is added only by the refund that completes a full withdrawal. Units the supplier cancelled count as returned once the order has a committed `order_cancelled` refund, so refund the cancellation first, then the return of the remaining units.
2. `refund_exceeds_captured`: a goodwill or cancellation refund already took part of the captured money. Reduce the amount to `capacity_minor` (the remaining captured amount).
3. A cancelled linked refund leaves its return linked, so that return cannot be refunded again through the capped path, and if it was the completing return its shipping cannot be either. Workaround (owner decision, R-041): an admin refund without `return_request_id`, capped only by the captured money. Record the return id and the reason in the refund request.
4. `return_value_required` / `ordered_required`: the caller did not send the order's line and shipping totals. Use the admin routes, which always send them; never call the module directly.

## Medusa order shows no refund (B185-03)
Symptom: after a refund request reached `succeeded`, the Medusa order still shows `summary.refunded_total` 0 and `payment_status` captured (launch rehearsal G4).
1. This is by design. Refunds run only through the governed post_purchase flow, which calls Stripe itself; the payment provider's `refundPayment` stays disabled, so Medusa never records a refund for our payments.
2. The source of truth for money returned is the refund request (`GET /admin/ac/post-purchase/refunds?store_id=<sc_id>&order_id=<order_id>`, status `succeeded`, `provider_refund_id`) and its finance ledger entry (`customer_refund_ref`, source `stripe_test`). Do not create a Medusa refund by hand: the refund cap subtracts both, so it would only refuse later refunds.
3. Code that needs "money already refunded" adds the succeeded refund requests to Medusa's refunds: the admin order cancel guard (a fully refunded order can now be cancelled) and the supplier submission gate (`refund_settled` blocks buying from the supplier once a refund succeeded).
4. Governance `effect_mode`: a refund approval shows `simulation` because Stripe runs in TEST mode only (D-020): it uses the simulation autonomy level and budget and is refused in production. A return approval shows `live` because it is an internal action with no outside effect. A future live refund takes the same approval chain (level, reasons, approval check); only the budget mode (`real`) and the production plus `decision_ref` gate differ, and an approval given in one mode is refused in the other (tests in `apps/backend/src/lib/governance/__tests__/policy.unit.spec.ts`).

## Change log
- 2026-11-26 PROMPT-002 AG-002-04: created (T-002-04).
- 2026-11-26 PROMPT-002 AG-002-04: Postgres `sslmode=disable` case added from the Arm run.
- 2026-11-26 PROMPT-002 AG-002-04: Redis password and `storefront.env` cases (security review D-01, D-03).
- 2026-12-12 B125-07: refunds of returns (shipping cap, supplier-cancelled units, cancelled linked refund workaround).
- 2026-12-19 B185-03: Medusa order shows no refund (ledger and refund requests are the source of truth; effect_mode).
