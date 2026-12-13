---
name: fraud_risk
description: Post-payment order risk screening, buyer velocity limit, owner-approved risk release.
---
# Capsule: fraud_risk
Last verified: 7c984b45 (branch task/B135-03 on PR 120 base, unmerged). Paths are under apps/backend/ unless they start with apps/ or docs/.

## Entry points and key files
- src/lib/order-ops/risk.ts (pure rules, RISK_RULE_VERSION risk-v2, strict facts schema, assessOrderRisk)
- src/workflows/post-purchase/flows.ts:1168@7c984b45 screenOrderRisk; :1240 authorizeRiskRelease; :1280 latestRiskAssessment
- src/workflows/post-purchase/sources.ts:304@7c984b45 medusaRiskFacts (facts reader); :280 resolveCardFingerprints
- src/modules/post-purchase/service.ts countRecentCardOrders (risk_assessment.facts card_fingerprint_hash, raw SQL)
- src/api/admin/ac/order-ops/[order_id]/risk-release/route.ts (POST {store_id, approval_id?})
- src/api/store/ac/rate-limits.ts startEmailLimiter + buyerEmailKey; wired in src/api/store/ac/checkout/[cart_id]/start/route.ts:438@7c984b45
- src/lib/governance/catalogue.ts action order.risk_release; policy.ts:405@7c984b45 approval_gated cap; src/modules/governance/rules.ts autonomy refine
- docs: docs/architecture/commerce-operations.md 4.8, docs/architecture/checkout-hardening.md 4.2

## Invariants
- Screening runs after payment and capture; a risk_review decision only holds the order (side state risk_review), never cancels or refunds.
- Rules are deterministic and use behavioural signals only (country mismatch, velocity, value, failed payments, new-customer high value, card velocity); no sensitive attribute can reach them (strict schema). Unknown facts become reasons, never guesses.
- order.risk_release: default_level 3 (owner approval), approval_gated. Level > 3 needs an owner decision_ref (rules.ts rejects, policy.ts caps to 3). Level 0 = disabled, so never use 0 for "approval".
- The approval binds order, total, assessment id, rule version and reasons: an approval for one assessment cannot release another.
- Release: 403 approval_required (with pending request id) until approved; then order -> eligibility_pending recorded as the admin. Payment untouched.
- previous_orders counts only same-e-mail, same-channel orders >= 24 h older (ESTABLISHED_ORDER_AGE_MS), not canceled/draft.
- Card fingerprint stored only as a hash; >1 captured Stripe payment = fingerprint facts null (unknown).
- Buyer velocity limiter keys on a hash of the e-mail, never the address; fails open (screening still applies). Env START_EMAIL_RATE_LIMIT=20, START_EMAIL_RATE_WINDOW_SECONDS=3600.

## Test commands
- Unit: `cd apps/backend && TEST_TYPE=unit NODE_OPTIONS=--experimental-vm-modules npx jest --runInBand src/lib/post-purchase/__tests__/risk.unit.spec.ts src/workflows/post-purchase/__tests__/sources.unit.spec.ts src/lib/governance/__tests__/risk-release.unit.spec.ts src/api/store/ac/__tests__/buyer-velocity.unit.spec.ts`
- HTTP: `cd apps/backend && TEST_TYPE=integration:http NODE_OPTIONS="--experimental-vm-modules --max-old-space-size=4096" npx jest --runInBand --forceExit integration-tests/http/order-ops.spec.ts` (also post-purchase, governance, checkout specs)

## Unmerged branches that change this module
- task/B135-03 4138d752 + fix 7c984b45 (IR-W2-140 fixed; IR-W2-143 ACCEPT, lows L1 level 0-2 makes holds unreleasable, L3 24 h history residual).

## Gotchas
- Release leaves the risk_review owner exception open (IR-140 L1, batch later).
- previous_orders still counts refunded orders and uses exact e-mail match (doc-level limit).
- Card fingerprint hash is unkeyed SHA-256 (IR-140 L3).

## Update rule
- Whoever changes this module updates this file and bumps Last verified to their head sha.
