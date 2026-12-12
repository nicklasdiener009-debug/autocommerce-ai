# Local development

Status: proposed
Owner: GitHub/DevOps (AG-001-02)

Setup for the approved stack (D-010): a TypeScript monorepo with a Medusa v2 backend (`apps/backend`) and a Next.js storefront (`apps/storefront`), using local PostgreSQL and Redis in Docker. The apps are foundation skeletons with **no product features**. Every command below was run from a fresh clone on 2026-11-26 (see [Stack setup](#stack-setup-d-010)).

## Prerequisites
- Git 2.30+
- Python 3.11+ (standard library only; no `pip install` needed for tooling)
- Node.js **26.13.1** (pinned in `.nvmrc`; `engines` allows `>=26.13.0 <27`). Use nvm (`nvm install && nvm use`) or a download from nodejs.org
- pnpm **10.28.0** (pinned in `package.json` `packageManager`). Node 26 no longer ships Corepack, so install pnpm with `npm install -g pnpm@10.28.0`
- Docker with Compose v2, for local Postgres and Redis (and to run actionlint/gitleaks locally, [ci-cd](ci-cd.md))
- `openssl` (or any random generator) for local secrets

## Get the code
```
git clone https://github.com/nicklasdiener009-debug/autocommerce-ai.git
cd autocommerce-ai
```
The repository is private; you need access granted by the owner and your own credentials (never share tokens).

## Branches and worktrees
```
git fetch origin
git worktree add ../wt/<TASK-ID> -b task/<TASK-ID>-<slug> origin/main
cd ../wt/<TASK-ID>
```
Never work on `main`; see [git workflow](git-workflow.md).

## Run the checks
```
python3 scripts/check_docs.py                         # exit 0 = docs valid; else one "path:line: message" per problem
python3 -m unittest discover -s scripts/tests -v      # tooling tests
```
Run both before every commit that touches docs or scripts. They are exactly what CI runs.

## Environment and secrets
Each app has a committed `.env.example` with **placeholders only**: `apps/backend/.env.example` and `apps/storefront/.env.example`. Copy it to `.env` (backend) or `.env.local` (storefront); real env files are git-ignored. The Postgres password in `docker-compose.yml` and the backend example (`local-dev-only`) is a throwaway value for a container bound to 127.0.0.1. It must never be reused anywhere else. Generate `JWT_SECRET`, `COOKIE_SECRET` and `AUTH_MFA_ENCRYPTION_KEY` locally (commands below). Never paste secrets into commands, issues or logs.

### Secrets and switches from PROMPT-009..015
Names and purpose only. Never commit or paste values; generate each on the machine that uses it with `openssl rand -hex 32` (64 hex characters).

| Name | Purpose | Required |
|---|---|---|
| `CHECKOUT_RETURN_SECRET` | Signs the checkout return link so the return page can trust it. | Outside development and test (production start check). |
| `CHECKOUT_RETURN_SECRET_PREVIOUS` | The old signing secret, accepted for verification only while a rotation runs. | Only during rotation. |
| `LOG_HASH_SECRET` | Keys the hashes that replace identifiers in access logs (log privacy). | Production, at server start (not for migrate, build or seed). |
| `PII_HASH_SECRET` | Keys hashes of personal data kept for matching or audit. | Outside development and test. |
| `MARKETING_CONSENT_HASH_KEY` | HMAC key for marketing consent subject keys, 32 or more characters. | Outside development and test; without it consent routes answer 503 `hash_key_missing`. |
| `SUPPORT_EMAIL_HASH_KEY` | Keys the hash of customer email addresses in support records. | Outside development and test. |

Switches (sweeps and schedules are off unless the value is `on`): `ORDER_OPS_SCHEDULE`, `POST_PURCHASE_SCHEDULE`, `FINANCE_LEDGER_BACKFILL` and its window `FINANCE_LEDGER_BACKFILL_DAYS` (number of days to backfill).

Rotating `CHECKOUT_RETURN_SECRET`:
1. Copy the current value of `CHECKOUT_RETURN_SECRET` into `CHECKOUT_RETURN_SECRET_PREVIOUS`.
2. Generate a new value for `CHECKOUT_RETURN_SECRET`.
3. Restart the backend and worker. Links signed with the old secret still verify; new links use the new one.
4. After the longest lifetime of a return link has passed, remove `CHECKOUT_RETURN_SECRET_PREVIOUS` and restart.

## Troubleshooting
- `python3: command not found` or version < 3.11: install Python 3.11+.
- `check_docs.py` link errors: fix the relative link or add the missing document; do not delete the check.
- Line-ending noise: `.gitattributes` normalises to LF; configure your editor with `.editorconfig`.
- `ERR_PNPM_UNSUPPORTED_ENGINE` or Node version errors: switch to Node 26.13.1 (`nvm use`).
- Port 5432/6379/9000/8000 in use: stop the other service, or change the host port in `docker-compose.yml` together with `DATABASE_URL`/`REDIS_URL`.
- `db:migrate` cannot connect: check `pnpm services:up` finished healthy and that `DATABASE_URL` matches the compose values.
- `create-medusa-app` or `next dev` fails on telemetry hosts behind a strict proxy: set the telemetry variables above.

## Stack setup (D-010)

### 1. Install dependencies
```
nvm install && nvm use                 # or put Node 26.13.1 on PATH another way
npm install -g pnpm@10.28.0
pnpm install --frozen-lockfile
```
pnpm prints "Ignored build scripts: msgpackr-extract, protobufjs". This is expected: only the packages listed under `onlyBuiltDependencies` in `pnpm-workspace.yaml` may run install scripts. The two skipped ones are optional and the apps work without them.

### 2. Start Postgres and Redis
```
pnpm services:up                       # docker compose up -d --wait (postgres:17-alpine, redis:7-alpine)
```
Data persists in the `postgres-data` volume. `pnpm services:down` stops the containers; `docker compose down -v` also deletes the local data.

### 3. Configure and migrate the backend
```
cp apps/backend/.env.example apps/backend/.env
for k in JWT_SECRET COOKIE_SECRET AUTH_MFA_ENCRYPTION_KEY; do
  sed -i "s/^$k=.*/$k=$(openssl rand -hex 32)/" apps/backend/.env
done
pnpm --filter @autocommerce/backend db:migrate
```
On macOS use `sed -i ''` instead of `sed -i`.

### 4. Run the apps
```
pnpm dev                               # both apps via Turborepo
```
| App | URL | Check |
|---|---|---|
| Backend health | http://localhost:9000/health | returns `OK` |
| Medusa Admin | http://localhost:9000/app | admin login page |
| Store API | http://localhost:9000/store/products | `400` without a publishable API key (expected: store routes are scoped to a sales channel key) |
| Storefront | http://localhost:8000 | market chooser (NL/DE) |

To create a local admin user: `pnpm --filter @autocommerce/backend exec medusa user -e <email> -p <password>` (local only).

**Worker mode.** `MEDUSA_WORKER_MODE` selects `shared` (default: API and background work in one process), `server` or `worker`. Production runs `server` and `worker` as two processes (ADR-0002). To try this locally:
```
cd apps/backend
MEDUSA_WORKER_MODE=server npx medusa develop
MEDUSA_WORKER_MODE=worker PORT=9001 DISABLE_MEDUSA_ADMIN=true npx medusa develop   # second terminal
```
**Redis.** When `REDIS_URL` is set, `medusa-config.ts` uses the Redis event bus, workflow engine and locking modules, which Medusa labels "for production". Without it, Medusa falls back to its in-memory modules, which are for development only.

### 5. Checks (same as CI)
```
pnpm format:check    # Prettier (pnpm format to fix)
pnpm lint            # ESLint per app
pnpm typecheck       # tsc --noEmit (storefront runs next typegen first)
pnpm test            # Jest unit tests (backend), Vitest (storefront)
pnpm build           # medusa build + next build
pnpm check           # all of the above in order
```
Backend integration tests (`pnpm --filter @autocommerce/backend test:integration:http`) need Postgres and Redis running; see [First shopping journey backend](#first-shopping-journey-backend-prompt-002).

### Storefront (PROMPT-002, AG-002-02)
The storefront (`apps/storefront`) is the NL/DE shopping journey from [first-shopping-journey.md](../architecture/first-shopping-journey.md): market chooser at `/`, catalogue `/<locale>`, product `/<locale>/products/<handle>`, cart, checkout details, Stripe handoff, return, cancel and order pages. Every Medusa call runs on the server.
```
cp apps/storefront/.env.example apps/storefront/.env.local
# set NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY to the demo key created by the backend seed
pnpm --filter @autocommerce/storefront dev      # http://localhost:8000
pnpm --filter @autocommerce/storefront test     # Vitest: dictionaries, routing, money, cart/checkout states, payment states
```
- `NEXT_PUBLIC_MEDUSA_BACKEND_URL` and `NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY` are read only by server code, but Next.js inlines them at build time: set them before `next build`.
- Without a reachable backend every page still renders and shows "shop not reachable" instead of data.
- Cookies (`ac_cart`, `ac_locale`, `ac_order_<order_ref>`, at most 5, indexed by `ac_orders`) are httpOnly and `Secure` in production builds; browsers accept `Secure` cookies on `http://localhost`.
- UI strings live in `apps/storefront/i18n/{nl,de}.ts` (one shared type; a missing key fails `pnpm typecheck`). Placeholder images are `apps/storefront/public/demo/*.svg` (mug, t-shirt, tote-bag, notebook, water-bottle, cap, socks, poster); seed products reference them as `/demo/<name>.svg`.
- With Cache Components, pages you navigated away from stay in the DOM hidden by React Activity. In Playwright use `getByRole` or `.filter({ visible: true })`.

### Telemetry
Medusa, Next.js and Turborepo collect anonymous telemetry by default. Set `MEDUSA_DISABLE_TELEMETRY=true`, `NEXT_TELEMETRY_DISABLED=1` and `TURBO_TELEMETRY_DISABLED=1` (CI does).

## First shopping journey backend (PROMPT-002)

Contract: [first-shopping-journey.md](../architecture/first-shopping-journey.md). Stripe runs in TEST mode only (D-020); the backend refuses to start when any Stripe key is not a test key.

### Environment
Add to `apps/backend/.env` (names in `.env.example`; never commit values):

| Name | Value |
|---|---|
| `STRIPE_TEST_SECRET_KEY` | Stripe TEST secret key (`sk_test_...`). Optional for browsing; required to start checkout. In CI it comes from the Actions secret of the same name |
| `STRIPE_WEBHOOK_SECRET` | `whsec_...` printed by `stripe listen` (see below). Without it every webhook is answered `400` |
| `STOREFRONT_URL` | `http://localhost:8000`, used for the Stripe success and cancel URLs |
| `STATUS_RATE_LIMIT` | Optional. Failed order status lookups per minute per client IP before `429` (default 30) |
| `START_RATE_LIMIT` | Optional. Checkout start calls per minute per cart before `429` (default 10) |
| `FEED_RATE_LIMIT` | Optional. Product feed (`/store/ac/feed`) requests per rate-limit window per client IP before `429` (default 20, fails closed) |
| `FEED_STORE_RATE_LIMIT` | Optional. Product feed catalogue builds per rate-limit window per store, all IPs together (default 60, fails closed) |
| `PAYMENT_UNRECONCILED_MINUTES` | Optional. Minutes after Stripe captured a payment with still no order before the status route answers `needs_attention` and logs `payment.unreconciled` (default 10) |

### Seed and reset
```
pnpm --filter @autocommerce/backend db:migrate
pnpm --filter @autocommerce/backend seed:demo      # idempotent; run it as often as you like
pnpm --filter @autocommerce/backend db:reset       # LOCAL ONLY: drops the public schema, migrates, seeds
```
The seed creates sales channel `AutoCommerce Demo`, its publishable key `AutoCommerce Demo storefront` (printed as `publishable_key=pk_...`; publishable keys are public by design), regions `Nederland` and `Deutschland` (EUR, prices include VAT), test VAT (NL 21%, DE 19%, labelled TEST CONFIGURATION), stock location `Demo warehouse (virtual)`, one `Standard shipping` option per region at the D-045 flat rates (NL EUR 4.95, DE EUR 5.95 incl. VAT, free from EUR 50), 8 `demo-` products (one draft, one sold-out variant) and nl-NL/de-DE translations. `db:reset` refuses any database that is not on `127.0.0.1` or `localhost`, and refuses `NODE_ENV=production`; it needs `psql` on the PATH.

### Local webhook testing
With a Stripe test account and the Stripe CLI:
```
stripe listen --forward-to localhost:9000/hooks/payment/stripe-checkout_stripe-checkout
```
Put the printed `whsec_...` into `STRIPE_WEBHOOK_SECRET` and restart the backend. Without Stripe access (for example in the cloud, where api.stripe.com is blocked by owner choice), the integration tests sign events locally: `integration-tests/helpers.ts` (`signedEvent`) builds an event, signs it with `stripe.webhooks.generateTestHeaderString` and posts it to the webhook route. Those are signed **fixtures**: they prove our code, not Stripe.

What happens to a webhook: a middleware verifies the signature (300 s tolerance; bad or missing signature is `400` and nothing else happens), claims the Stripe event ID in the `order_access` module's `processed_stripe_event` table (a repeat is answered `200` and ignored; if anything downstream fails, the claim is released so Stripe's retry is processed), drops paid events for payment sessions Medusa no longer has (`payment.orphaned`) or with a different amount (`payment.amount_mismatch`), then hands the event to Medusa, which re-verifies (3,600 s tolerance) after its 5 s delay and completes the cart into an order. Logs carry identifiers only.

### Integration tests
```
export DB_HOST=localhost DB_USERNAME=autocommerce DB_PASSWORD=local-dev-only REDIS_URL=redis://localhost:6379
pnpm --filter @autocommerce/backend test:integration:http
```
Use `localhost`, not `127.0.0.1`: the Medusa 2.23.0 test runner turns on TLS for any other host, and the local Postgres has none, so every suite times out. The runner creates its own temporary database (the DB user needs `CREATEDB`). The tests start a local Stripe **fixture** server on port `12111 + JEST_WORKER_ID` and set fixture-only environment values (`integration-tests/helpers.ts`); `STRIPE_FIXTURE_API_URL` is honoured only when `NODE_ENV=test` and only for localhost. CI command: the same, with Postgres and Redis service containers.

### Rate limits
Both limits are simple in-process fixed windows (contract section 7); counters are per process and reset on restart. Over the limit the answer is `429 { code: "rate_limited" }`.
- `GET /store/ac/orders/:order_ref/status` counts only **failed** lookups (unknown ref, missing or wrong token) per client IP, so a valid token is never throttled. This matters because the storefront calls the route server-side: behind it every visitor has the storefront server's IP.
- `POST /store/ac/checkout/:cart_id/start` is limited per cart, since each call may create a Stripe Checkout Session.

Other hardening from the security review: failed event-bus jobs are removed from Redis (`removeOnFail`), so a webhook payload does not stay there after its last retry; the order access token is rotated only after the start call reused or created its session; each amount update of a payment session gets its own Stripe idempotency key.

From the code review (AG-002-06): `POST /store/carts/:id/complete` is blocked for store clients (`404`), so only the verified webhook completes carts; the start route checks Stripe itself and answers `409 { code: "payment_pending" }` before replacing a session that is paid or processing; a captured payment whose cart cannot be completed (for example stock ran out) shows `needs_attention` after `PAYMENT_UNRECONCILED_MINUTES` and logs `payment.unreconciled` with identifiers only. Handle it by hand in the Stripe test dashboard; nothing is refunded automatically.

### Health
`GET /health` returns `200 OK` when the HTTP server is up (Medusa built-in, no auth, no database check). Use it for process liveness only.

## Coverage
| Requirement | Heading |
|---|---|
| Clone and prerequisites | Prerequisites; Get the code |
| Branches | Branches and worktrees |
| Run checks | Run the checks |
| Env/secrets | Environment and secrets |
| Stack part | Stack setup (D-010) |

## Change log
- 2026-11-26 Claude Code workflow validation (T-001-06): no content change.
- 2026-11-26 T-002-02 (AG-002-02): storefront section (env, commands, cookies, dictionaries, placeholder images, Activity note).
- 2026-11-26 T-001-07 (AG-001-07): stack setup for the approved stack (D-010): prerequisites, install, services, backend config and migration, running apps, worker mode, checks, troubleshooting. Commands verified from a fresh clone.
- 2026-11-26 PROMPT-002 AG-002-01: first shopping journey backend: Stripe env names, seed and reset, local webhook testing with signed fixtures, integration tests, status rate limit, health.
- 2026-11-26 PROMPT-002 AG-002-01: security review B-01..B-05: rate limits (failed status lookups, per-cart start), `removeOnFail`, token rotation order.
- 2026-11-26 PROMPT-002 AG-002-01: code review AG6-01/02/05/06: cart completion blocked, `payment_pending` pre-check, `needs_attention`, `PAYMENT_UNRECONCILED_MINUTES`.
- 2026-12-12 B34: documented PROMPT-009..015 secrets (checkout return with rotation, log, PII, marketing consent, support email hash keys) and schedule switches.
