# Environment reference: feeds, webhooks, live payments, bounces

Status: DRAFT (B120-06, 2026-12-12). Names checked against the code; defaults as in the code at the commit named per row.
Owner: CEO session (preparation); Owner (every live switch).

Scope: environment variables and fixed limits added late in wave 2c that operators must know before staging or go-live. General backend variables are in [`apps/backend/.env.example`](../../apps/backend/.env.example) and the [local development table](../engineering/local-development.md). The live-payment switches change nothing without an explicit owner approval in the current project ([go-live runbook](go-live-runbook.md)).

## Variables

| Name | Default | Effect | Source |
|---|---|---|---|
| `FEED_RATE_LIMIT` | 20 | Product feed (`GET /store/ac/feed`) requests per rate-limit window per client IP. Over the limit: `429`. Fails closed (limiter down → `429`). | `apps/backend/src/api/store/ac/feed/shared.ts` (2c side merge 2) |
| `FEED_STORE_RATE_LIMIT` | 60 | Feed catalogue builds per window per store, all IPs together. Counted only once the store is open for publication. Fails closed. | same file |
| `AC_ALLOW_LIVE_PAYMENTS` | unset (off) | Live Stripe switch. Only the exact value `true` counts. | `modules/stripe-checkout/guard.ts` (task/B115-02, not yet merged) |
| `AC_LIVE_PAYMENT_STORES` | unset (no store) | Comma-separated store profile ids (`acstore_...`) allowed to take live payments. Other stores and the demo store get `409` at checkout start. | same |
| `AC_EMAIL_EVENTS_SECRET` | unset | Shared secret (at least 32 characters) for the bounce and complaint webhook (`/hooks/email-events`). Unset or too short: the route answers `503` and writes nothing (fails closed). | `lib/email/bounce-events.ts` (task/B115-01, not yet merged); procedure in `docs/ops/email-bounces.md` on that branch |

## Live payments: all four conditions

A live Stripe key (`sk_live_`, `rk_live_` or `pk_live_` in any variable) stops backend startup unless ALL of these hold: `AC_ALLOW_LIVE_PAYMENTS=true`, `AC_LIVE_PAYMENT_STORES` lists at least one store, `NODE_ENV=production`, and `AC_ENVIRONMENT=production` (never staging or test). With all four the backend starts in live mode and logs a warning line. Setting them is an OWNER step (budget €0, no live payments without approval).

## Fixed limits (not configurable)

| Limit | Value | Effect | Source |
|---|---|---|---|
| Stripe webhook raw body | 1 MB (`STRIPE_WEBHOOK_BODY_LIMIT = "1mb"`) | Larger requests get `413` before the signature guard runs. Replaces Express's 100 KB JSON default, which would have refused large Stripe events (Stripe publishes no hard maximum; GUESS that 1 MB is enough). | `apps/backend/src/api/guards/stripe-webhook.ts` (B115-05, B112-04) |

## Not yet in the staging template

Add `FEED_RATE_LIMIT` / `FEED_STORE_RATE_LIMIT` only to tune them. Add `AC_EMAIL_EVENTS_SECRET` to `staging.env` once B115-01 merges. Leave `AC_ALLOW_LIVE_PAYMENTS` and `AC_LIVE_PAYMENT_STORES` unset outside an owner-approved production go-live.
