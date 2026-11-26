# Integrated code review — AG-002-06 (independent reviewer, read-only subagent)

Status: record
Owner: CEO

Reviewed `main` at `4b0fe0f` (backend, storefront, E2E suite and workflow) for payment and order integrity, price integrity, guest order access, contract conformance, test quality and localisation completeness. The security review ([security-review.md](security-review.md)) was not repeated. Subagent on opus, read-only, 156,098 tokens, 41 tool uses, 320 s (harness-reported); cost n/a. The reviewer ran backend unit tests (84/84) and storefront vitest (79/79), but not the integration tests, the E2E suite or real Stripe.

**Verdict: no critical or high findings.** The payment, price and token integrity checks hold. Two medium findings should be fixed or accepted before go-live.

## Findings
| ID | Sev | Where | Issue | Disposition |
|---|---|---|---|---|
| AG6-01 | medium | `apps/backend/src/api/guards/stripe-webhook.ts`, `medusa-config.ts`, status route | A captured payment whose cart completion fails permanently (for example, two guests pay for the last unit: stock is checked at start but not reserved) leaves no replayable event. The status route then answers `pending` forever, and nothing logs that a payment arrived without an order. | Sent to AG-002-01 for a fix: a `payment.unreconciled` log and a distinct state after N minutes |
| AG6-02 | medium | `apps/backend/src/api/middlewares.ts` | `POST /store/carts/:id/complete` is not blocked for store clients. With an async payment method, Medusa 2.23 can complete the cart into an order with no payment. The CEO confirmed the missing rule. | Sent to AG-002-01 for a fix: block the route and add a test |
| AG6-03 | low | start route, webhook pre-check | Address and email rules are enforced only at start. A cart edit that keeps the total leaves the open session payable, so an order can carry data the start route would reject. | Deferred to PROMPT-003 (bind a hash of the validated cart to the session) |
| AG6-04 | low | start route reuse path | Reuse does not ask Stripe whether the session is still `open`, so an async-failed session's URL can be reused, and a paid session can get 200 instead of 409. | Deferred to PROMPT-003 |
| AG6-05 | low | `apps/backend/src/api/store/ac/constants.ts` | A comment says the webhook takes the start lock; it does not. | Sent to AG-002-01 (comment fix) |
| AG6-06 | low | backend integration tests | There is no test for the start route's `409 payment_pending`, which depends on matching message text. | Sent to AG-002-01 (add a test) |
| AG6-07 | info | integration and E2E tests | The price test accepts both outcomes (ignored or 400), and no test covers the poller's delayed-webhook phase. | Deferred to PROMPT-003 |

## Checked and found correct (reviewer)
- **Amounts:** BigInt arithmetic, half-up rounding. The outcome requires the session id, `amount_cents`, `amount_total`, EUR, `livemode=false` and `mode=payment` to match. The webhook pre-check compares the amount with the Medusa session.
- **Payment states:** failed, expired and cancelled sessions never map to captured. Duplicate and concurrent webhooks create one order (an atomic primary-key claim, the cart lock and the order-link check).
- **Return page:** it shows only backend state.
- **Refunds:** `refundPayment` throws and logs `payment.refund_required`.
- **Storefront:** it sends only variant and quantity and never computes a payable total. Store payment-collection and payment-session creation are blocked.
- **Guest access:** the token is 32 bytes. Only its SHA-256 hash is stored, compared in constant time with a dummy hash, so every miss is the same 404. The cookie is httpOnly, SameSite=Lax and Secure in production. Only `ref` appears in URLs.
- **Contract:** every custom file maps to a piece in contract section 9.
- **Localisation:** NL and DE share one typed dictionary, so their keys are identical. Tests check parity, and there is no hard-coded English customer text.

## Not checked (reviewer)
- The integration and E2E tests and real Stripe. The CEO ran the integration tests separately (26/26 on `main`) and read the real-Stripe E2E log.
- Whether async payment methods such as SEPA are enabled in the Stripe test account. That decides whether AG6-02 and AG6-04 can occur in practice.

## Change log
- 2026-11-26 PROMPT-002 CEO: created from the AG-002-06 hand-back.
