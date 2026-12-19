# External services inventory

Status: proposed (B135-06; from a grep of fetch, Stripe, SMTP, Redis and HTTP client calls on the 2c head)
Owner: CEO

Every outbound dependency of the backend, worker and storefront. Hosts are never hard-coded: all come from env or config. Re-grep before launch (`fetch(`, `new Stripe`, `createTransport`, `new Redis`).

| Service | Called by | Config (env) | Timeout and retries | On failure |
|---|---|---|---|---|
| Stripe API (checkout session, retrieve, refund) | `modules/stripe-checkout/client.ts`, `refund.ts`, status and start routes | `STRIPE_TEST_SECRET_KEY` (live keys refused), `STRIPE_WEBHOOK_SECRET` | 20 s per try (`STRIPE_TIMEOUT_MS`, set in B135-06; Stripe default was 80 s), `maxNetworkRetries` 2; refund passes its own 20 s and an idempotency key | Checkout start returns an error, order status falls back to a pending state, refunds are reconciled later (never repeated blindly) |
| Stripe webhooks (inbound) | `guards/stripe-webhook.ts` | `STRIPE_WEBHOOK_SECRET` | signature check, body size limit | Stripe resends; processing is idempotent |
| Mail transport (SMTP) | `modules/notifications/providers/email/service.ts` | `MAIL_TRANSPORT`, `SMTP_HOST/PORT/USER/PASSWORD/SECURE/REQUIRE_TLS` | connect 10 s, greeting 10 s, socket 20 s; retry through the notice path (4 attempts, backoff) | Notice stays pending or uncertain; admin decides; no blind re-send |
| Supplier feeds and APIs | `lib/supplier/http/client.ts` (the only supplier HTTP client) | per supplier config, `SUPPLIER_*` secret refs, allow-listed hosts | connect 5 s, total 30 s (max 120 s), 3 retries with jitter, 3 redirects, size caps | Run marked failed or partial, records quarantined, supplier health degrades, existing data untouched |
| Catalogue images | same client, `image` allow-list | `CATALOGUE_IMAGE_HOSTS` | total 30 s, 1 retry, no redirects, 5 MiB | Image rejected (`image_not_allowed`), product stays without it |
| Storefront images | Next image optimiser | `CATALOGUE_IMAGE_HOSTS` (build time) | Next defaults | Broken image; page still renders |
| Storefront to backend | `apps/storefront/lib/medusa/client.ts` | `NEXT_PUBLIC_MEDUSA_BACKEND_URL`, publishable key | `AbortSignal.timeout(10 s)` per call | Error page; no retry |
| Redis | rate limiter (`lib/rate-limit/redis.ts`), readiness (`lib/ready/redis.ts`), Medusa event bus, workflow engine, locking | `REDIS_URL` | limiter: connect 2 s, command timeout, 1 retry; readiness: connect 1.5 s, no retry | Limiters fail open or closed per limiter (checkout open, order lookup closed); `/ready` reports not ready |
| Postgres | Medusa | `DATABASE_URL` | Medusa/pg defaults (no explicit statement timeout set) | Requests fail with 5xx; see [incident-response.md](../operations/incident-response.md) |
| Backups (staging) | `docs/operations/staging/backup.sh` | `backup.env` (Backblaze B2) | restic defaults | Failure marker file, see [staging-runbook.md](../operations/staging-runbook.md) |
| Telemetry | Medusa, Stripe | `MEDUSA_DISABLE_TELEMETRY=true`; Stripe client `telemetry: false` | n/a | none sent |

## Findings
1. Fixed: the Stripe client had no explicit timeout (stripe-node default 80 s per try, up to about 4 minutes with 2 retries). Now 20 s; test `modules/stripe-checkout/__tests__/client-timeout.unit.spec.ts`.
2. Open (not trivial): Postgres has no statement or connection timeout configured; a stuck query holds the request until the platform timeout. Needs a decision on values.
3. Open: nodemailer SMTP has timeouts but the Medusa notification call itself has no overall deadline beyond them (about 40 s worst case); acceptable, noted.
4. No other `fetch`, axios or raw HTTP call exists in backend or storefront code besides the ones listed (the admin launch page `fetch` only calls the same backend through the admin SDK).
5. No analytics, ads, CDN or other third-party host is called at runtime; Stripe's hosted payment page and Stripe.js are the only third-party browser traffic.
