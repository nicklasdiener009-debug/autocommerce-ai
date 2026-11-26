# Contract review — AG-002-06a (independent reviewer, read-only subagent)

Status: record
Owner: CEO

Reviewed first-shopping-journey.md v1 and market-and-checkout-rules.md against installed Medusa 2.23.0 and stripe 23.2.0 code (no network). 120,849 tokens, 45 tool uses, 287 s (harness-reported); cost n/a.

Findings (13): F1 critical, token hash in client-writable `cart.metadata`; F2 high, cart ID exposes guest PII and is in URLs; F3 high, store clients can create payment sessions and plant a foreign paid Checkout Session; F4 high, orphaned paid sessions after cart changes; F5 high, Medusa compensation calls `refundPayment`; F6 medium, webhook handler cannot read the Medusa amount; F7 medium, core subscriber drops failed/canceled; F8 medium, Stripe status vs payment_status mixed; F9 medium, second signature check can exceed 300 s tolerance; F10 low, Translation Module has no feature flag (locale via `x-medusa-locale`); F11 low, tax field names; F12 low, `expires_at` minimum 30 min; F13 low, email sent to Stripe (processor).

CEO verification: F1 reproduced by reading `dist/api/store/carts/validators.js` (`UpdateCart.metadata` accepted) and `query-config.js` (`metadata` default field); F3 by `payment-collections/validators.js` (`data` record accepted). All 13 accepted; contract v2 (same commit as this file) applies every recommended change.
