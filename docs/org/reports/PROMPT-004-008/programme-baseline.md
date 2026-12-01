# PROMPT-004..008 programme baseline (Phase 0)

Status: authoritative (programme CEO, reconciled 2026-11-29 20:00-20:30 UTC)
Owner: CEO

The owner replaced the standalone PROMPT-004 with one integrated programme (PROMPT-004..008) on 2026-11-29 14:12 UTC, plus a parallel-execution addendum (15:35 UTC). This is the reconciled starting state. Evidence classes: **CEO-verified** (checked by the programme CEO in this session), **agent-reported** (a workstream thread said so; not yet checked).

## 1. Repository and CI (CEO-verified)
- `main` = `22d2bca` (merge of PR #44, PROMPT-004 contract). No open PRs. CI, Stack CI and E2E on `22d2bca`: success (runs 46088588949, 46088588925, 46088588966).
- On main: catalogue import (PROMPT-003), checkout/Stripe TEST, guest order access, order emails, Redis rate limits with IPv6 /64 keys (#42), module seams (#41), the PROMPT-004 pipeline contract [supplier-pipeline.md](../../../architecture/supplier-pipeline.md) v1.0 with `src/lib/supplier/contract.ts` only (types, no runtime code), `fast-check` 4.10.2.
- Nothing for PROMPT-005..008 exists in code. Programme contract for them: [product-lifecycle.md](../../../architecture/product-lifecycle.md) v0.1 (this PR).

## 2. Earlier PROMPT-004 work (reused, not redone)
The first PROMPT-004 CEO thread (2026-11-27 20:27 UTC) wrote the contract, briefs AG-004-00..08, the [starting-state audit](../PROMPT-004/initial-state-audit.md) and a checklist (50 rows), then all its threads stopped on usage limits until 2026-11-29 20:00 UTC. That CEO thread hands over to this one; its contract and briefs stay the PROMPT-004 baseline.

| Workstream | Thread | Branch (pushed) | State at 20:05 UTC (agent-reported) |
|---|---|---|---|
| AG-004-02 QA: R-032, property tests, R-023, thresholds | Raise money and order test coverage | not yet pushed | tests for notifications, hook, subscribers, jobs written; property tests in progress |
| AG-004-03 registry, safe HTTP, connectors | Build supplier registry and connectors | `claude/project-thread-8f3e2f` | registry, HTTP client, 3 connectors, mapper, test server written; tests and docs next |
| AG-004-04 canonical, normalise, identity, mapping | Build supplier product normalisation and mapping | `claude/project-thread-fqnfzw` | first PR (canonical + normalise + property tests) being prepared |
| AG-004-05 stock and cost sync | Build supplier stock and cost sync | not yet pushed | first drafts of stock and cost sync; migration and tests next |
| AG-004-06 orchestration, quality, admin, E2E | Build supplier sync orchestration and admin | `claude/project-thread-xynvqv` (WIP `dbd7e5a`) | module, orchestrator, scheduler, metrics, quality written; admin API, CLI, E2E next |

None of this is merged or reviewed, so every PROMPT-004 implementation row starts at IN PROGRESS, not IMPLEMENTED.

## 3. Carried-in findings
| Item | Finding | Programme status | Evidence / handling |
|---|---|---|---|
| R-014 | Oracle Ampere runtime untested | BLOCKED (owner: no VM, D-024) | Not a prerequisite for any stage |
| R-023 | `ajv` moderate advisory, migration tooling path | IN PROGRESS | AG-004-02 |
| R-025 | Unexplained E2E failure on PR #31 head `0cd7dd7` | AWAITING VERIFICATION | CEO-verified: E2E workflow history (100 runs) shows no failure after run 45971011674 (2026-11-27 09:07, the R-025 run); all earlier failures were PROMPT-002 development on 2026-11-26. Close as not recurred unless AG-004-02 finds otherwise |
| R-026 | Guest email retention | BLOCKED (owner) | Re-asked through the approvals thread with PROMPT-008 privacy work |
| R-027 | Backblaze B2 card / Object Lock | BLOCKED (no server, D-024) | Checked when a server goes ahead |
| R-028 | IPv6 rate-limit keys | VERIFIED | CEO-verified: `/64` cases in `lib/rate-limit/__tests__/rate-limit.unit.spec.ts` (9 matches) and both route specs, merged in #42 `85847cd`, CI green on main |
| R-030 | Remote product images not rendered | NOT STARTED | Stage 006/007 storefront presentation (image allow-list in `next.config.ts`) |
| R-031 | Notification detection backlog under a flood | ACCEPTED RISK (low, documented) | AG-004-02 confirms doc entry |
| R-032 | Money/order coverage below 95 % | IN PROGRESS | Money code 98-100 % unit lines after #42; notifications, hook, subscribers, jobs below; AG-004-02 |
| AG7-13/14/15 | Module boundaries | VERIFIED | CEO-verified: merged in #41 `a6c46d2` (`src/lib/checkout`, `src/lib/log`, `stripe-checkout/public.ts`); supplier code boundaries enforced by contract section 2 and review grep |
| AG7-17 | Property-based tests | IN PROGRESS | `fast-check` added in #44; AG-004-02 (money), AG-004-04/05 (supplier) |

## 4. Plan
**Complete:** stack, checkout and catalogue foundations (PROMPT-001..003); PROMPT-004 contract; R-028; module seams.
**Needs correction:** checklist rows were seeded only to K-01 (50 of about 90 PROMPT-004 rows); fixed in the master checklist.
**Needs implementation:** all of PROMPT-004 Phases 2-9 (in progress), then 005, 006, 007, 008.
**Blocked:** R-014, R-027 (no server); R-026 and any real-visitor analytics (owner retention/consent decision); live supplier integration (no supplier account, owner approval for any account); live publication, campaigns, spend, live Stripe (owner gates, not requested).
**Can proceed now:** the five PROMPT-004 workstreams; programme contract (this PR); PROMPT-005 test fixtures and scoring evaluation cases once AG-004-04's canonical types merge.
**Owner approval needed now:** none. Later: publication policy per store (007), analytics consent and retention (008), any real supplier account.

### Dependencies and gates
004 (supplier data) → 005 (research reads link, offer, cost, quality, reliability) → 006 (validation reads research and catalogue) → 007 (launch reads validation; publication needs owner approval) → 008 (measures published or controlled products). A stage's implementation starts only when its inputs are merged and CEO-verified; its preparation (fixtures, schemas, threat model) may start once the previous stage's interfaces are frozen. Gate per stage: acceptance criteria in the master checklist all VERIFIED or disclosed, independent security and code review with no open Critical/High, CI and E2E green on main, stage report written.

### Agents and concurrency
Usage limits stopped the whole organisation twice (2026-11-27 20:42 and 2026-11-28 00:39 UTC, the second for about two days). The programme therefore runs at most about five concurrent workstream threads plus the CEO, and starts review and next-stage threads as current ones finish, instead of all at once. PROMPT-004 now: AG-004-02..06 (five threads). Next: security review AG-004-07 and code review AG-004-08 when the first PRs open, each read-only on the strongest available model; PROMPT-005 research engineer and fixture/test engineer when AG-004-04 and AG-004-05 merge. The Claude Code CLI is not used unless a workstream needs it; if used, its commands and evidence are recorded.

## 5. Master checklist
One persistent page for the programme: https://claude.ai/artifact/G7eAEtKYfh8Eo61uz9NxM5 (the former PROMPT-004 checklist, extended; source `docs/org/checklist/programme-004-008.html`). UPDATE STATUS stays on-demand ([update-status.md](../../procedures/update-status.md)).
