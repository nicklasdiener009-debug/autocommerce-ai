# Stripe webhook events

Status: Active (FINAL-04)
Owner: CEO (payments)

This page is the single list of the Stripe events the backend's webhook endpoint must receive. The go-live checklist, the owner launch to-do and the staging `stripe-cli` service link here. A unit test (`apps/backend/src/modules/stripe-checkout/__tests__/webhook-events-doc.unit.spec.ts`) fails when the code handles an event type that this page or the staging forwarder does not list.

## Endpoint
`https://api.<domain>/hooks/payment/stripe-checkout_stripe-checkout`. Each environment gets its own signing secret (`STRIPE_WEBHOOK_SECRET`, `whsec_...`). The backend checks the signature of every event and refuses `sk_live_` keys (D-020).

## Events to subscribe
| Event | Code constant | What the backend does |
|---|---|---|
| `checkout.session.completed` | `HANDLED_EVENT_TYPES` | Authorises and captures the payment when the amount matches the order (Medusa payment workflow). |
| `checkout.session.async_payment_succeeded` | `HANDLED_EVENT_TYPES` | The same, for delayed payment methods. |
| `checkout.session.async_payment_failed` | `HANDLED_EVENT_TYPES` | Marks the payment failed; no order is created. |
| `checkout.session.expired` | `HANDLED_EVENT_TYPES` | Releases the session; no order. |
| `charge.dispute.created` | `DISPUTE_EVENT_TYPES` | Books a `chargeback` in the finance ledger (once per dispute) and opens a high `payment_uncertain` exception. Never refunds. |
| `charge.dispute.closed` | `DISPUTE_EVENT_TYPES` | Books `chargeback_reversal` when the dispute was won. |
| `charge.dispute.funds_withdrawn` | `DISPUTE_EVENT_TYPES` | Catches an inquiry that turns into a chargeback. |
| `charge.dispute.funds_reinstated` | `DISPUTE_EVENT_TYPES` | Books the money Stripe gives back. |
| `refund.failed` | `REFUND_EVENT_TYPES` (PR 197) | Marks our refund request failed and opens an exception, so the customer is not told the money is on its way. |
| `charge.refund.updated` | `REFUND_EVENT_TYPES` (PR 197) | Follows a refund's status after it was created (for example pending, then failed). |

Until PR 197 merges, the backend answers the two refund events as not supported (HTTP 200, nothing changes), so subscribing early is harmless.

## Setup (one-click steps for the owner)
1. Stripe dashboard (TEST mode first): Developers, Webhooks, Add endpoint, paste the endpoint URL above.
2. Choose "Select events" and tick the ten events in the table.
3. Copy the signing secret into `STRIPE_WEBHOOK_SECRET` for that environment and restart the backend.

On staging, the `stripe-cli` service in `docker-compose.staging.yml` forwards the same ten events (`stripe listen --events ...`), so no dashboard endpoint is needed there.

## Replay and checks
- Stripe resends an event until it gets a 2xx, and the dashboard's "Resend" sends it again. The webhook guard records each event id and answers a repeat with `{"received": true, "duplicate": true}` without processing it again (`apps/backend/src/api/guards/stripe-webhook.ts`). Behind that, the checkout path makes one order and one capture per session, and disputes book once per dispute id.
- Verify after setup: pay one test order, then resend its `checkout.session.completed` from the dashboard. The answer shows `duplicate: true` and the order count stays the same. For disputes, follow the staging check in [go-live-checklist.md](go-live-checklist.md).
- An event type that is not in this table is answered as not supported and ignored. Subscribe only the events above.
