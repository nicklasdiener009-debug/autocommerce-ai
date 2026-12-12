# Wave 2c handover (PROMPT-009..015)

Status: draft, state as of 2026-12-12 14:30Z (not a verified release)
Owner: CEO (PROMPT-009..015 lead)

Durable memory for wave 2c. Branch `claude/prompt-009-015-wave-2c`, base main 04109fe (PR 116). Nothing here is live: everything runs in simulation or Stripe TEST mode (D-020). Rules: D-019 (merge only on green CI on the exact head, review and CEO acceptance, merge commit), EUR 0, no live sends. Related: [stage reports](stage-report-015.md), [activation checklist](../../../operations/activation-checklist.md), [go-live checklist](../../../operations/go-live-checklist.md), [wave 2b report in stage report 015](stage-report-015.md).

## What wave 2c adds
| Area | Content | Evidence |
|---|---|---|
| Self-service | Customer return and cancel flow (AG-016-02 fixes accepted, IR-W2-76); e2e AG-016-04 REJECTED until H1 (order-lines leak on e-mail proof) is fixed (IR-W2-83); CI job AG-016-06 | IR-W2-70, 76, 83 |
| Order-status links | Signed order links (`ORDER_LINK_SECRET`), status page, `ac_orders` index; AG-015-44 stops saving `status_url` in the notification row | IR-W2-79 |
| Support | Inbox, classifier with blind sets h19/h20 (0 missed escalations, 0 injection misses on seen sets), reply send path AG-010-36 (simulation unless smtp, governance, pause, identity and injection checks) | IR-W2-74, AG-010-37 report |
| Consent mailer | Marketing consent signup and confirm; one `consentSimulated()` predicate, boot-time mail liveness | IR-W2-82, AG-013-20 report |
| Owner overview | Control-centre tiles per store (approvals, support, exceptions, captured amount) | IR-W2-80, AG-015-41 report |
| Shipping money | D-045 rates (NL 4.95, DE 5.95 incl. VAT, free from EUR 50), cheapest-option checkout, shipping refund and contribution v2 (AG-012-07, not reviewed) | IR-W2-77, AG-012-05 report |
| Launch rehearsal | Launch screen and packaging (AG-007-22/23), `docs/operations/launch-rehearsal*` | IR-W2-73, 81 |
| Read cache | LRU+TTL store read cache with Redis generation counter (AG-015-46, B91) | not reviewed |
| Governance | Requests carry `store_id` (route authz, IR-W2-45/66) | contract section 6 |

## Owner to-dos (nothing here is done by an agent)
1. Set `ORDER_LINK_SECRET` and the `LEGAL_SELLER_*` values before any real order (see go-live checklist).
2. Lawyer review of legal pages before go-live (D-048, not waivable); accountant check of VAT, invoices and shipping income split.
3. Real sends (e-mail, support replies, marketing), live Stripe keys, ads and production deploys each need explicit owner approval (activation checklist). Real support replies stay simulation until then.
4. Turn off unused connectors and plugins.

## Known open items (branch names, heads at last report)
- Self-service e2e `task/AG-016-04` @2783932: REJECT, fix round pending; CI job `task/AG-016-06-self-service-ci` @c1e6fe6 needs the fixed head merged first, then review.
- Shipping money `task/AG-012-07-shipping-money` @21bef61: opus money review pending (IR-W2-84). Open: item-removal setup in shipping-free-rule.spec, contract 4.7.2 text, `profitability.ts` still v1 label. From IR-W2-77: fix M1 and M2 before go-live.
- Support send `task/AG-010-36-support-send` @7051931: opus security review pending; 26 unit fails in 7 suites to compare with base; decision made: reply on a no-order case only to the case's own intake contact.
- Support blind sets: set 21 (`task/AG-010-34-holdout-21` @8068aa3) measured once on the B86 head (`task/AG-010-37-support-h20` @ddf0d47); set 22 (`task/AG-010-38-holdout-22` @2a94a1d) unseen.
- Read cache `task/AG-015-46-store-read-cache` @28b8e6f: 1 unit test (follower after leader close) times out; HTTP spec, typecheck and load test not run. Backend `/store/products` about 26 req/s (see [load test](../../../operations/load-test-reads.md)); proxy cache versus more processes undecided.
- Approvals route has no `store_id`, so the launch `packageApprovals` call cannot be store-scoped; decision: add an optional `store_id` (B96).
- Owner overview L4 (default demo store without `store_profile` not listed) and L5 (supplier tile runs a full monitoring report per store) not done.
- Consent mailer and owner overview fixes (735563bf, 81fd3a8) and AG-015-44 (de1d2115) are merged into 2c; PR for 2c opens only after one opus integration review.
- Gates not green on base: 39 known unit failures on Node 22 (need Node 26), 5 pre-existing backend tsc errors in marketing specs (AG-015-47 cleaned typecheck, build ok), known route-authz integration fails (mutating routes sweep, marketing/privacy store scope). Adversarial suite SEC-0915-65..67 pinned failing until the B48 fix lands; B95 re-checks on 2c.
- Docs follow-ups: promotion refusal text (D-043) and the check of `SUPPORT_INTAKE_SWEEP` against `.env.example`.

## Resume
Read CLAUDE.md, this file, the latest handover in the project files, the checklist JSON, live GitHub state. Next review number IR-W2-84. Results live in `/mnt/project-files/reports-0915/` and `/mnt/project-files/reviews/`.
