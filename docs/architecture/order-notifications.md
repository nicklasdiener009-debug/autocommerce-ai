# Guest order notifications (PROMPT-003 workstream C)

Status: accepted (CEO review of PR #30, 2026-11-27)
Owner: CEO

How AutoCommerce sends guest order emails and operator alerts. Payment and order rules stay in [first-shopping-journey.md](first-shopping-journey.md); this document only adds notifications on top of them. Stack: [ADR-0001](adr/ADR-0001-technology-stack.md).

## 1. Principles
1. Emails follow verified backend state only. The customer confirmation is sent for an order whose payment Medusa captured through the `stripe-checkout` provider, which only the signature-verified webhook path produces. The Stripe success URL and the status route never send anything.
2. A notification can never affect an order. Sending runs after the order exists, in a subscriber and a worker job, and every error is caught, recorded and retried.
3. At most one email per (subject, template), backed by a database record.
4. Logs and dispatch records carry identifiers and reason codes, never an address, a name or an email body.
5. Free options only. No external email account is used until the owner approves one.

## 2. Events and messages
| Message | Trigger | Recipient | Template |
|---|---|---|---|
| Order confirmation (NL/DE) | Medusa `order.placed`, re-checked: payment captured via `pp_stripe-checkout_stripe-checkout` | order email | `order-confirmation` |
| Operator alert: payment captured without an order | event `ac.payment.unreconciled` `{ cart_id, payment_session_id }` (emitted by the checkout paths, AG-003-04) and the detection job `ac-detect-unreconciled-payments` (every 5 minutes) | `NOTIFY_OPERATOR_EMAIL` | `ops-payment-unreconciled` |

- An order that is not (yet) captured is retried on the backoff schedule and then skipped with reason `not_paid`, so an admin draft order never gets the guest email.
- The detection job finds Stripe-checkout payment sessions from the last 2 days whose cart has no order, and treats one as unreconciled when Medusa recorded a capture, or when Stripe (read-only lookup, at most 50 per run) reports the Checkout Session paid, and the payment is older than `PAYMENT_UNRECONCILED_MINUTES` (default 10, the same threshold as the status route's `needs_attention`). It only alerts: it never completes a cart, refunds or changes payment state. One alert per payment session.
- Fairness (security review S3-06, code review AG7-03): sessions are read oldest first (pages of 500, at most 5,000 per run; `detection.truncated` is logged beyond that). Every Stripe result is stored in `ac_payment_check` (payment session ID, outcome code, final flag, check count, time). Sessions Stripe showed as expired, failed or not bound, or already alerted, are never looked up again. A still-open session is re-checked after 5, 10, 20, 40 and then every 60 minutes. Within the 50 lookups per run, never-checked sessions go first (oldest first), then due re-checks (least recently checked first). A flood of open sessions therefore delays a paid one by at most the flood size divided by 50, in 5-minute runs, and cannot hide it forever.
- Payment failure or cancellation emails are not sent in this slice (CEO: deliberately deferred, checklist C2-02). The customer sees the result on the Stripe page and the status page; no order exists; and an email to an abandoned checkout is closer to marketing, which needs consent and legal review first. Revisit when the owner decides on customer messaging.

## 3. Provider and transport
Built on Medusa's Notification Module (`@medusajs/medusa/notification`). The `email` channel goes to our provider `ac-email` (`apps/backend/src/modules/notifications/providers/email`); the `feed` channel keeps Medusa's default local provider. Swapping the email provider means registering a different provider for the `email` channel; the dispatcher does not change.

`ac-email` renders the template from the minimal data in section 6 and hands it to a transport chosen by `MAIL_TRANSPORT`:

| `MAIL_TRANSPORT` | Use | Effect |
|---|---|---|
| `noop` (default) | local quick start | renders, sends nothing, records an id `noop:...` |
| `smtp` | dev/staging with Mailpit; later a real relay | nodemailer SMTP to `SMTP_HOST:SMTP_PORT` |
| `memory` | tests only (refused unless `NODE_ENV=test`) | in-process outbox |

nodemailer 10.4.0 (MIT-0, no dependencies) is the SMTP library; the CEO approved it as a library, not a new service (PROMPT-003, 2026-11-27).

### Provider evaluation (checked on the providers' pages, 2026-11-27)
| Option | Free allowance | EU data | Account | Fit |
|---|---|---|---|---|
| Mailpit (self-hosted SMTP catcher, MIT) | unlimited, nothing leaves the server | stays on our VM | none | **dev/staging now** |
| Brevo | 300 emails/day, API and SMTP on the free plan, no credit card | France and Germany (EU servers) per brevo.com | needed | **recommended for later real sending** |
| Mailjet | 6,000/month, 200/day, Send API and SMTP | not stated on the pricing page | needed | alternative |
| Resend | 100/day, 3,000/month, API and SMTP | region choice exists; EU not stated | needed | alternative |
| Scaleway TEM | 300 per organization on the free tier (period not stated) | GUESS: EU (Scaleway is EU-based; not stated on the page read) | needed | alternative |
| Amazon SES | the SES free tier is no longer available to new customers (AWS blog, 2026-07-21) | region choice | needed | not free |

Mailpit's SMTP port is 1025 and its web UI 8025. In staging the UI must stay on localhost or behind the staging access control (AG-003-01 owns the compose file). Before any real sending the owner decides the provider (forwarded as P3-05) and a sender domain with SPF/DKIM; those credentials go in the server environment only (`SMTP_USER`, `SMTP_PASSWORD`, referenced by name).

TLS rule (security review S3-07): the backend refuses to start with `MAIL_TRANSPORT=smtp` to any host other than the local catcher (`mailpit`, `localhost`, `127.0.0.1`, `::1`) unless `SMTP_SECURE=true` (implicit TLS, usually port 465) or `SMTP_REQUIRE_TLS=true` (STARTTLS required). TLS 1.2 is the minimum.

## 4. Reliability
Dispatch records live in the `ac_notifications` module, table `ac_notification_dispatch`: `template`, `subject_id` (order ID or payment session ID), `status` (`pending`, `sending`, `retry`, `sent`, `failed`, `skipped`), `attempts`, `next_attempt_at`, `locked_until`, `last_error` (code), `external_id` (provider message ID), `sent_at`. No recipient or content.

- **Duplicates:** a unique index on (`subject_id`, `template`). A repeated `order.placed`, a duplicate webhook or a second detection finds the existing row and sends nothing. Our dispatch row is the only source of truth for "sent" (code review AG7-01). Medusa 2.23's `createNotifications` skips an idempotency key whose record is still `pending`, so one shared key would lose the email after a crash mid-send. Each attempt therefore uses its own Medusa key, `<template>:<subject_id>:<attempt>`, and the row is marked sent only after the provider call returned with a `success` record.
- **Delivery guarantee: at least once, duplicates rare.** If the connection drops after the relay accepted a message but before we saw its reply, we record a failure and retry, so the guest can get a second copy. A crash after a successful send and before `markSent` also leads to a second copy after the lease expires. When a real provider with an idempotency API is chosen (P3-05), pass `<template>:<subject_id>` as its idempotency key to remove these duplicates.
- **Concurrency:** a sender takes a row with one conditional `UPDATE ... RETURNING` (due `pending`/`retry`, or `sending` with an expired 120 s lease). Only one sender wins; a crashed sender's row is picked up after the lease. Outcome writes (`sent`, `retry`, `failed`, `skipped`) are conditional on the lease holder (`status = 'sending'` and the claimed attempt number). A stale sender whose lease was taken over changes nothing and logs `notification.lease_lost`.
- **Retries:** job `ac-notification-retries` runs every minute in the worker. Backoff after attempt 1 to 5: 30 s, 2 min, 10 min, 30 min, 2 h; after 6 attempts the row is `failed` and `notification.failed` is logged at error level. SMTP 5xx replies are permanent and not retried.
- **Delivery status:** `sent` means the SMTP relay accepted the message (`external_id` = its Message-ID). Bounces and opens are not tracked; a real provider's webhooks could add that later.
- **Outage:** the order, its payment and the status page do not depend on email. Tests prove the order stays `paid` while the provider is down and the email arrives once after it recovers.

## 5. Templates
`apps/backend/src/modules/notifications/templates/index.ts`, plain TypeScript with HTML escaping and single-line subjects. Locale from the order's `locale` (carts carry it), else the shipping country, else `nl-NL`.

Order confirmation: order number (`display_id`), status paid, each item with quantity, unit price and line total, subtotal, shipping, VAT included, total, currency formatted for the locale, a support line from `MAIL_SUPPORT_CONTACT` (placeholder by default), and a TEST banner stating that no real order was placed. Every subject starts with `[MAIL_ENV_LABEL]` (default `TEST`; an empty value still shows `TEST`). No legal, tax or company details are included. NL and DE wording is a first draft; native-speaker review remains an owner task.

## 6. Customer data sent to the provider
| Message | Personal data | Other data |
|---|---|---|
| Order confirmation | customer email address (recipient) | order number, item titles and variant titles, quantities, prices, totals, currency, locale |
| Operator alert | none (recipient is the operator address) | cart ID, payment session ID, payment ID, capture time if known, amount, currency |

Not sent: name, postal address, phone, order_ref, access token, Stripe IDs in customer emails. Medusa's own `notification` table stores the recipient and this data per message, like any order data in the database. This document does not claim GDPR compliance; the owner's privacy decisions and a processor agreement with any real provider are still required.

## 7. Configuration
Environment variables (see `apps/backend/.env.example`): `MAIL_TRANSPORT`, `MAIL_FROM`, `MAIL_ENV_LABEL`, `MAIL_SUPPORT_CONTACT`, `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_REQUIRE_TLS`, `SMTP_USER`, `SMTP_PASSWORD`, `NOTIFY_OPERATOR_EMAIL`, `PAYMENT_UNRECONCILED_MINUTES`. Nothing here is read by the storefront.

## 8. Tests
- Unit (`apps/backend/src/modules/notifications/__tests__`): duplicate events, concurrent claims, delayed delivery with backoff, giving up after the last attempt, permanent SMTP rejection, not-paid orders, lost leases, store failures never throwing, logs without addresses; NL/DE templates, escaping, labels; provider transports and error codes; per-attempt Medusa keys and lease-conditional writes; detection fairness behind a flood of open sessions, lookup budget, remembered results and re-check backoff; the SMTP TLS rule.
- Integration (`apps/backend/integration-tests/http/notifications.spec.ts`, real Postgres and Redis, FIXTURE Stripe): one NL email for a paid order despite 4 concurrent deliveries and a repeated `order.placed`; DE template; success URL and status polling alone send nothing; failed and expired payments send nothing; provider outage leaves the order paid and the retry job delivers once; a captured payment without an order raises one operator alert without customer data, also when the event arrives as well; a crash mid-send with Medusa's record left `pending` is still delivered once after the lease.

## Change log
- 2026-11-27: first version (AG-003-03).
- 2026-11-27: accepted by the CEO; delivery guarantee stated; C2-02 deferral recorded.
- 2026-11-27: S3-06/AG7-03 detection fairness, S3-07 TLS rule, AG7-01 dispatch row as source of truth, lease-conditional writes.
