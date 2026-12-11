# PROMPT-009..015 programme plan

Status: authoritative (programme lead, 2026-12-11); the CEO updates it at each wave
Owner: CEO

Owner prompt: [PROMPT-009-015.md](../../prompts/PROMPT-009-015.md). Contract: [commerce-operations.md](../../../architecture/commerce-operations.md). Baseline: [phase-zero-baseline.md](phase-zero-baseline.md). Checklist rows: programme `PROMPT-009..015` in [programme-checklist.json](../../checklist/programme-checklist.json).

## 1. How the programme runs
- **Lead**: the thread "Run the PROMPT-009 to 015 programme" (development CEO for this programme). It owns the contract, the plan, the checklist rows, shared files (`medusa-config.ts`, `src/api/middlewares.ts`, `src/lib/ops/`, lockfile), integration branches, reviews and merges under D-019.
- **Workers**: one project thread per work package (D-036), started by the coordinator from the briefs in [briefs/](briefs/). A worker pushes only its `task/AG-...` branch and reports to the lead with the completion report template. Workers never open PRs to `main` and never merge.
- **Integration**: the lead merges verified worker branches into `claude/prompt-009-015-wave-N`, adds the shared-file entries, runs the full gates, asks an independent reviewer (a fresh subagent that did not write the code; Opus for money, orders, auth, governance), fixes findings, opens one PR per wave and merges it under D-019.
- **Dependencies on PROMPT-007/008**: wave 1 touches none of their files. Wave 2 packages that need `store_profile`, store price lists or the 008 campaign section start only after PRs 86 and 88 (and their wave 1 integration) are on `main`.

## 2. Work packages
| ID | Stage | Package | Depends on | Owned paths (contract section 3) | Reviewer | Risk | Wave |
|---|---|---|---|---|---|---|---|
| AG-0915-00 | all | Contract, plan, baseline, checklist rows, `src/lib/ops/` frozen types | none | `docs/`, `src/lib/ops/` | independent docs/contract review | M | 0 (lead) |
| AG-009-01 | 009 | Order state machines, supplier routing, supplier-order connector framework and simulation connector, `supplier_order` module (orders, items, submissions, shipments, tracking), admin routes | 00 | `src/lib/order-ops/`, `src/lib/supplier-orders/`, `src/modules/supplier-order/`, `src/api/admin/ac/supplier-orders/` | Opus reviewer + test-reviewer | H | 1 |
| AG-009-02 | 009 | Finance ledger (append-only entries, corrections, reconciliation recon-v1, CSV export) and operational exception queue | 00 | `src/modules/finance-ledger/`, `src/lib/finance/`, `src/modules/ops-exception/`, `src/api/admin/ac/finance/`, `src/api/admin/ac/exceptions/` | Opus reviewer | H | 1 |
| AG-011-01 | 011 | Governance: action catalogue, policy evaluation, autonomy settings, action approvals bound to parameters, budgets with concurrent-safe reservations, pause switches, admin routes | 00 | `src/modules/governance/`, `src/lib/governance/`, `src/api/admin/ac/governance/` | Opus reviewer + security review | H | 1 |
| AG-010-01 | 010 | Support cases, identity rule, versioned knowledge base, deterministic classifier nl/de/en, escalation, grounded drafts, evaluation dataset, admin routes | 00 | `src/modules/support/`, `src/lib/support/`, `src/api/admin/ac/support/` | Opus reviewer | H | 1 |
| AG-012-01 | 012, 014 | Pure pricing and profitability formulas, cost model, price recommendation; currency conversion and market definitions | 00 | `src/lib/pricing/`, `src/lib/currency/`, `src/lib/markets/` | Sonnet reviewer + property tests | M | 1 |
| AG-013-01 | 013 | Marketing channel adapter framework with mock adapters and campaign state machine; SEO checks | 00 | `src/lib/marketing-channels/`, `src/lib/seo/` | Sonnet reviewer | M | 1 |
| AG-0915-W1 | all | Wave 1 integration: wire modules and routes, governance binding into supplier submission, full gates, independent review, PR, merge | 009-01, 009-02, 011-01, 010-01, 012-01, 013-01 | shared files | Opus reviewer | H | 1 (lead) |
| AG-009-03 | 009 | Risk screening, returns workflow (`post_purchase` module), refund requests and governed Stripe TEST refund execution with reconciliation | W1 | `src/modules/post-purchase/`, `src/lib/order-ops/risk.ts`, new governed method in `stripe-checkout` (lead reviews line by line) | Opus + security | H | 2 |
| AG-009-04 | 009 | Order operations orchestration: `order_ops` records from paid orders, subscribers and workflows (payment verified → routing → submission → shipment sync), queue interruption recovery, fulfilment notifications nl/de/en | W1 | `src/modules/order-ops/`, `src/workflows/order-ops/`, `src/subscribers/order-ops-*`, notification templates (CEO-arbitrated) | Opus | H | 2 |
| AG-010-02 | 010 | Support HTTP intake (contact form route, rate-limited), support analytics, privacy-request workflow, NL/DE/EN templates | W1 | `src/api/store/ac/support/`, `src/lib/support/analytics.ts` | Opus | M | 2 |
| AG-011-02 | 011 | Runtime agent catalogue, business state read model, decision records, objectives, durable workflows with limits, reports | W1 | `src/lib/governance/agents.ts`, `src/modules/commerce-ceo/` | Opus + architecture | H | 2 |
| AG-012-02 | 012 | Price proposals, preview, governed apply through PROMPT-007 store prices, history, rollback, alerts | W1, PROMPT-007 on main | `src/modules/pricing/` | Opus | H | 2 |
| AG-013-02 | 013 | Marketing plans, consent and suppression, attribution and conversion dedupe, advertising budgets via governance, optimisation recommendations | W1, PROMPT-008 on main | `src/modules/marketing-ops/` | Opus | H | 2 |
| AG-014-01 | 014 | Store registry extension of `store_profile`, provisioning workflow, market activation controls, store pause and recovery, cross-store isolation tests | W1, PROMPT-007 on main | `src/modules/store-registry/` | Opus + security | H | 2 |
| AG-015-01 | 015 | Owner control centre (Medusa admin extensions), every control real or marked unavailable | wave 2 | `src/admin/` | Opus + UI review | M | 3 |
| AG-015-02 | 015 | Controlled 30-step business simulation and adversarial suite | wave 2 | `integration-tests/http/simulation/` | Opus | H | 3 |
| AG-015-03 | 015 | Security hardening review, observability, backup and restore test, incident procedures, activation checklist, owner guide | wave 2 | `docs/operations/`, `docs/security/` (lead) | Opus security | H | 3 |
| AG-0915-STAGE | all | Stage reports 009..015, final programme report, final acceptance | wave 3 | `docs/org/reports/PROMPT-0xx/` | Final acceptance reviewer | M | 4 |

## 3. Dependency graph
```text
AG-0915-00 ─┬─ AG-009-01 ─┐
            ├─ AG-009-02 ─┤
            ├─ AG-011-01 ─┤
            ├─ AG-010-01 ─┼─ AG-0915-W1 ─┬─ AG-009-03 ─┐
            ├─ AG-012-01 ─┤              ├─ AG-009-04 ─┤
            └─ AG-013-01 ─┘              ├─ AG-010-02 ─┤
                                         ├─ AG-011-02 ─┼─ AG-015-01, AG-015-02, AG-015-03 ─ AG-0915-STAGE
            PROMPT-007 on main ──────────┼─ AG-012-02 ─┤
            PROMPT-007 on main ──────────┼─ AG-014-01 ─┤
            PROMPT-008 on main ──────────┴─ AG-013-02 ─┘
```
Stage gates: 009 accepted after AG-009-01..04; 010 after AG-010-01..02; 011 after AG-011-01..02; 012 after AG-012-01..02; 013 after AG-013-01..02; 014 after AG-012-01 (currency) and AG-014-01; 015 after AG-015-01..03 and the final integration wave.

## 4. Gates every worker runs
From `apps/backend`: `pnpm typecheck`, `pnpm lint`, `pnpm test:unit`, and for modules `pnpm test:integration:modules` (local Postgres; setup in [local-development.md](../../../engineering/local-development.md)). HTTP integration tests for routes run at integration by the lead, one at a time (fixed port). A check that could not run is reported BLOCKED, never passed.

## 5. Capacity (measured 2026-12-11)
Cloud project threads started by the coordinator (five ran in parallel earlier today), subagents inside a thread, lead-created `git worktree` worktrees (built-in isolation refused), GitHub REST including pushes and merges, CI on every PR (CI about 15 s, Stack CI about 2 min, E2E longer). Claude Code CLI in the container is not signed in. Six wave 1 worker threads plus the lead is the first step; the lead raises it only when integration keeps up and usage limits allow.

## Change log
- 2026-12-11 Created (Phase Zero).
