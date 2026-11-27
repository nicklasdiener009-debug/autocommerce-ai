# Agent brief: AG-004-08 (Independent code and architecture review, read-only)

Status: authoritative
Owner: CEO

Prompt: PROMPT-004 Parts 2.2, 13 · Model: strongest available · Permission: R0 read-only · Rules: [AG-004-00](AG-004-00-common-rules.md)

Review every PROMPT-004 PR against the contract: module boundaries (no supplier imports from Stripe, notifications, order-access, store routes or storefront; grep evidence), adapter isolation, determinism, identity and merge safety, stock ordering and safety table, selling-price protection, run status honesty, lock expiry, test meaning (no coverage-only tests), property-test quality, migrations reversibility. Findings as AG8-NN with severity, file:line, scenario and fix in `docs/org/reports/PROMPT-004/AG-004-08-code-review.md`; post the summary to the CEO thread; re-review fixes.
