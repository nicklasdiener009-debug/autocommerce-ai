# Secret rotation runbook

Status: proposed
Owner: Owner (CEO prepares; the owner performs rotations in the provider dashboards)

How to rotate each secret without dropping an event or accepting an unsigned one (B138-02). Values are never written in docs, tickets or logs; use names only. The drills run in [secret-rotation.unit.spec.ts](../../apps/backend/src/modules/stripe-checkout/__tests__/secret-rotation.unit.spec.ts). Rotate after any suspected leak, when someone with access leaves, and at least yearly. Every rotation restarts backend AND worker (both read env at start). Check with `python3 scripts/ops/preflight.py` before and after.

## 1. Stripe webhook secret (`STRIPE_WEBHOOK_SECRET`, `STRIPE_WEBHOOK_SECRET_PREVIOUS`)
Two secrets are active during the rollover; an event is accepted if it verifies against either, and refused if neither verifies, if the header is missing or repeated, if no secret is configured, or if the timestamp is outside tolerance (300 s at ingress, 1 h in the worker).
1. Stripe dashboard, webhook endpoint, "Roll secret", choose an expiry of 24 h. Stripe now signs every event with both secrets.
2. Set `STRIPE_WEBHOOK_SECRET_PREVIOUS` to the old value and `STRIPE_WEBHOOK_SECRET` to the new one. Restart backend and worker. In-flight retries signed with the old secret still verify.
3. Send a test event from the dashboard; expect HTTP 200 and no `webhook.rejected` log line.
4. After the Stripe expiry has passed and one day without `webhook.rejected`, unset `STRIPE_WEBHOOK_SECRET_PREVIOUS` and restart.
Leak: skip the overlap. Roll with immediate expiry, set only the new secret, restart. Events already queued with the old signature are refused; re-send them from the dashboard (event delivery log).
Preflight warns when previous equals current.

## 2. Stripe API key (`STRIPE_TEST_SECRET_KEY`)
Test mode only (D-020); the live-key guard refuses `sk_live_` and `rk_live_` in any variable, including a leftover `_PREVIOUS`. There is no dual-key mode: the key is used only to call Stripe, nothing verifies against it.
1. Dashboard, API keys, "Roll key", expiry 24 h (the old key keeps working meanwhile).
2. Put the new key in `STRIPE_TEST_SECRET_KEY`, restart backend and worker (the client cache is per process and keyed by key, so the restart is what switches).
3. Create a test checkout and a test refund to confirm; then let the old key expire.
Never reuse the key as another secret (preflight blocks identical values).

## 3. Order link secret (`ORDER_LINK_SECRET`, `ORDER_LINK_SECRET_PREVIOUS`)
Mailed links stay valid for 90 days. Procedure and leak variant are in [staging-runbook.md](../operations/staging-runbook.md) section 11: move the old value to `ORDER_LINK_SECRET_PREVIOUS` (at least 32 characters, verify-only), set a new `ORDER_LINK_SECRET`, restart, delete the previous one after 90 days. Leak: do not set the previous one; all old links die at once (customers use the "send me a new link" flow). Preflight blocks when the two are identical.

## 4. Mail provider (`SMTP_USER`, `SMTP_PASSWORD`)
No overlap is needed on our side: mail is queued and retried.
1. Create a second credential at the provider where it allows two, else accept a short window.
2. Set the new `SMTP_USER`/`SMTP_PASSWORD`, restart backend and worker.
3. Trigger one test mail (order confirmation on staging); then revoke the old credential.
Mails queued during the restart are retried by the notification job; check `notification.failed` alerts stay at zero.

## 5. After every rotation
Record the date in the owner's secret log (name and date, no value). Confirm `webhook.rejected` and `notification.failed` are quiet for 24 h. A failed drill is a Q to the owner, never a reason to disable signature checks.
