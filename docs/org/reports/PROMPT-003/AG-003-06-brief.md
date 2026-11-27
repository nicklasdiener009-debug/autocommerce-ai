# Agent brief — AG-003-06 (independent code review, read-only)

Status: authoritative
Owner: CEO

Prompt: PROMPT-003 · Rows S-03, S-04 · Model: strongest available, high effort · Permission level: R1 (read-only)

## Scope
Same PRs as AG-003-05 (#28 to #32) on `main`. Contracts: `docs/architecture/checkout-hardening.md`, `catalogue-import.md`, `order-notifications.md`, `first-shopping-journey.md`; prior review `docs/org/reports/PROMPT-002/AG-002-06-code-review.md`.

## Focus
Correctness and integrity, not style: payment/order integrity after the binding change (no path that pays without an order record or creates an order with unvalidated data; no double charge; reuse logic), webhook/poller race conditions, idempotency of imports (repeat, partial failure, concurrent apply lock, Medusa workflow rollback), protected fields and sales-channel/publish rules, price integrity (BigInt/cents), NL/DE content preservation, notification exactly-once vs at-least-once, retry job behaviour, test quality (tests that pass for the wrong reason), contract conformance, and anything that regresses PROMPT-002 guarantees. Also an architecture view (S-04): module boundaries, new dependencies (ioredis, nodemailer), no parallel product DB.

## Output
Findings table (ID AG7-xx, severity, file:line, issue, failure scenario, recommended fix), checked-and-correct list, not-checked list, returned to the CEO thread. Token figures only if shown.
