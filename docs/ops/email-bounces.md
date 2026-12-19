# Email bounces and complaints

Status: B115-01 (provider-agnostic, test-covered with fakes only)
Owner: backend

## Route
`POST /hooks/email-events` (no Medusa auth; signature only).

- Env: `AC_EMAIL_EVENTS_SECRET` (32+ characters). Unset: the route answers 503 and writes nothing (fail closed).
- Header: `x-ac-signature: t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<raw body>">`, 300 s tolerance.
- Body: `{"events":[{"type":"bounce"|"complaint","bounce_type":"hard"|"soft","store_id":"...","address":"..."}]}`, at most 100 events. Put the store id in the provider's message tag or metadata, or let a small adapter add it.

## Behaviour
- Hard bounce (`bounce_type` hard or permanent) writes a `hard_bounce` suppression, a complaint writes `complaint`. Soft bounces are ignored.
- Suppression stops all marketing and newsletter mail (consent checks it before every send).
- Customer order mail is still sent to suppressed addresses, except after a `hard_bounce`: dispatch then skips it with reason `hard_bounced`. A failing lookup sends the mail.
- Idempotent (first reason stays); a write failure answers 500 so the provider retries. The audit log line carries the pseudonymous subject key, never the address.
- Needs `MARKETING_CONSENT_HASH_KEY` in production, as for consent.

## Owner steps at launch
Set `AC_EMAIL_EVENTS_SECRET`, point the provider's bounce and complaint webhook (or adapter) at the route, send a test event. Lifting a suppression is an admin action in the marketing module.
