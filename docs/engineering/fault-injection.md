# Fault-injection tests

Status: current (AG-015-18, 2026-12-12)
Owner: CEO

Suite: `apps/backend/src/__tests__/fault-injection/` (runs in `pnpm test:unit`, no internet). Real client libraries talk to scripted local servers (`fault-server.ts`), so failures are real socket behaviour.

| Dependency | Faults injected | Fail-safe claim asserted | Spec |
|---|---|---|---|
| Stripe refunds (real SDK) | 5xx, 429, HTML/empty/null/malformed JSON, foreign or odd refund objects, reset, truncated body, slow, closed port, refusal, replay | An unclear answer is `unknown`, never success or rejection; every retry carries the same idempotency key; nothing is sent without an allow; `lookup` never reports `absent` on a failure | `stripe-faults` |
| Stripe Checkout Session create | 5xx then ok, 5xx forever, malformed | Retries reuse one key; error is typed and carries no secrets | `stripe-faults` |
| Stripe webhook payloads | Missing or odd `data`, wrong object, livemode, unpaid, bad amounts, no ids, duplicates | Mapper never throws and never says `captured` for anything but a paid, consistent TEST session | `webhook-faults` |
| Redis (rate limiter, real ioredis) | Refused, hung, garbage reply | Fail mode applies within seconds (open: allow and warn; closed: refuse with Retry-After); identifier never logged | `redis-faults` |
| Email relay (real nodemailer) | 421 greeting, 550, 451, drop after DATA, refused | Bare `ac-mail:<code>`, no address; permanent fails once, transient retries with backoff, then fails after the attempt limit with an error log; duplicate event sends nothing | `smtp-faults` |
| Notification stack | Missing services, DB down, provider down | Entry points and the `order.placed` subscriber never throw (fixed here: they threw when a service could not be resolved) | `notification-container-faults` |
| Supplier HTTP | Reset, truncated, hang, flapping 5xx then ok, 4xx, body echo | Typed `ConnectorError`, bounded retries and time, no body in errors | `supplier-http-faults` |

Already covered elsewhere, not repeated: supplier order timeouts and invalid answers (`supplier-orders.unit.spec`, `flows.unit.spec`: maybe-sent, lookup by key, never re-sent blindly), marketing channel publish (`marketing-channels.unit.spec`: timeout before and after create, invalid response, reconciliation), analytics Stripe sync (`sync.unit.spec`), supplier feed parsing (`connectors.unit.spec`).

Not covered (no real dependency exists yet): live supplier, live channel and live analytics providers are simulations.
