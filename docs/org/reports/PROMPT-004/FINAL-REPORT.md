# PROMPT-004 stage report: Supplier Integration and Product Data Pipeline

Status: final
Owner: CEO (PROMPT-004..008 programme)

Date: 2026-12-01. All times are UTC. PROMPT-004 is stage 1 of the integrated programme PROMPT-004..008. The primary execution record is the [programme master checklist](https://claude.ai/artifact/G7eAEtKYfh8Eo61uz9NxM5) (rows with stage `PROMPT-004`). This report links to it and does not replace it. Programme baseline: [programme-baseline.md](../PROMPT-004-008/programme-baseline.md).

Evidence labels (as in the programme baseline):
- **Implemented:** the code is on `main`.
- **Tested:** automated tests for it ran green in CI on the merged head (CEO read the check runs).
- **Independently verified:** a review agent that did not write the code approved it (AG-004-07 security, AG-004-08 code and architecture).
- **Owner-confirmed:** the owner decided or confirmed it.
- **Deferred / Blocked:** not done, with the reason.
- **Agent-reported:** a workstream agent reported it and the CEO checked it only indirectly.

## A. Executive summary
PROMPT-004 delivered a supplier data pipeline on `main`, tested with fixture suppliers only. **No live supplier is connected** (LIVE-04 is blocked until the owner names a supplier and approves credentials). A fixture connector is not a live integration, and nothing here claims one.

- **Contract:** [supplier-pipeline.md](../../../architecture/supplier-pipeline.md) v1.3 (#44, #51, #53, #56). Supplier catalogue sources live in a reserved `sup-<supplier id>` namespace, so supplier data cannot be mixed with operator feeds (security M4).
- **Registry, safe HTTP client and connectors** (CSV, JSON and REST) with SSRF protection, supplier-bound secret references and per-supplier rate limits (#50, #55).
- **Normalisation and canonical validation** with quarantine of bad records (#46), and **catalogue links plus the import v1.4 supplier profile**, which never publishes and never sets a selling price (#54).
- **Stock and cost sync** into a separate `supplier_offer` record. Supplier cost and selling price are never conflated: no code path writes a selling price (#49).
- **Orchestration, scheduler, reliability metrics, quality score, admin API and CLI** (#48), and the **wiring of the real ports** with the end-to-end fixture test E-01 (#60, written by Codex under the owner's 2026-12-01 handoff).
- **Carried-in QA:** money and order coverage raised to the 95 % target with enforced thresholds and property tests (#47, #52), and the `ajv` and `glob` advisories closed (#47, #59).
- **Reviews:** independent security review (AG-004-07) and code and architecture review (AG-004-08), five rounds. One High (H1) and four Medium security findings, and ten Medium code findings (AG8-01, 02, 09, 10, 20, 23, 24, 25, 30, 34), were all fixed and re-verified before merge. **No Critical, High or Medium finding is open.**
- **Regression:** every merge had green CI on its exact head, including the Stripe TEST checkout E2E. `main` after the last merge (`14945bc`) is green (section G).

Readiness: **READY WITH DISCLOSED EXCEPTIONS** (section S).

## B. Stage results against the PROMPT-004 checklist
Checklist totals for stage `PROMPT-004` after this report's update (106 rows): see section P. All P0 build rows are **Implemented, Tested and Independently verified**. The exceptions are:
- **LIVE-04** live supplier integration: **Blocked** on the owner (no supplier chosen, no credentials, no spend).
- **X-R-014, X-R-026, X-R-027:** carried-in risks, **Blocked** on owner decisions from PROMPT-003 (no server, D-024; email retention; backup card check).
- **X-R-030** remote product images in the storefront: **Deferred** to PROMPT-007 (store operations), not needed for the pipeline.
- **X-R-031:** **Accepted risk** (unchanged from PROMPT-003).

## C. Architecture
Contract: [supplier-pipeline.md](../../../architecture/supplier-pipeline.md) v1.3. Stack unchanged (ADR-0001, ADR-0002): everything is Medusa v2 modules and plain TypeScript in `apps/backend`, with no new service, dependency or top-level directory.

| Layer | Where | PR |
|---|---|---|
| Supplier registry (`supplier` module) | `apps/backend/src/modules/supplier/` | #50, #55 |
| Safe HTTP client (https:443 only, env host allow-list plus per-supplier scope, DNS pinning, size, time and depth limits) | `src/lib/supplier/http/` | #50 |
| Connectors (CSV and JSON file or upload, REST with pagination), mapper | `src/lib/supplier/connectors/` | #50, #60 |
| Normalisers and canonical validation, quarantine | `src/lib/supplier/normalise/`, `canonical/` | #46 |
| Catalogue links, match candidates, import v1.4 supplier profile | `src/modules/supplier-catalogue/`, `src/lib/supplier/mapping/`, `src/modules/catalogue-import/` | #54 |
| Supplier offer: stock state, cost, cost history, price alerts | `src/modules/supplier-offer/`, `src/lib/supplier/sync/` | #49 |
| Sync runs, checkpoints, events, quality score, scheduler job | `src/modules/supplier-sync/`, `src/lib/supplier/orchestrator/`, `quality/`, `src/jobs/supplier-sync-scheduler.ts` | #48 |
| Real port wiring (`buildPipelinePorts`, per-run connector context) | `src/lib/supplier/orchestrator/wiring.ts` | #60 |
| Admin API `/admin/ac/suppliers/**`, CLI `supplier:sync`, research export | `src/api/admin/ac/suppliers/` | #48, #60 |

Data flow: connector fetch (RAW, kept as data) → normalise → canonical validation (bad records quarantined with field paths, never values) → per domain: catalogue through the PROMPT-003 importer under the supplier profile (draft only, no prices, no stock), stock and cost into `supplier_offer` (stock levels into Medusa inventory through workflows, cost only into the offer) → run report, reliability events and quality score.

## D. Features implemented
Each item is Implemented, Tested (CI on the merged head) and Independently verified (AG-004-08 approve, AG-004-07 no Medium or higher), unless stated.
- **Registry (S rows):** supplier records with status (configured, active, paused, failing, disabled), capabilities, schedules, secret references as names only (`SUPPLIER_<ID>__<NAME>`), supplier IDs of 2 to 36 characters with no `--`.
- **Connectors (C rows):** CSV, JSON and REST. Retries only on retryable codes with capped full-jitter backoff; a Retry-After above 300 s ends the request instead of waiting; credential-like URL parameters refused; link pagination never persists a URL with a query (L5).
- **Normalisation and mapping (K rows):** money as integer minor units with currency, stock states (`in_stock`, `backordered`, `preorder`, `out_of_stock`, `discontinued`, `unknown`), attributes as `spec:` keys, HTML stripped, text length caps, provenance `source_path: "unreported"` instead of an invented origin.
- **Catalogue links (P rows):** one link per supplier offer and variant, match candidates for operator decision (user actor required, AG8-25/35), unique-violation handling (AG8-36). Supplier runs never publish, never set prices, and leave omitted fields unmanaged (AG8-34).
- **Stock and cost (O rows):** ordering by feed timestamp, source order or arrival with stale-update rejection; full-snapshot reconciliation only from a snapshot newer than every stored offer (AG8-20); levels clamped to reserved quantity (AG8-21); cost drift checked against a baseline (AG8-22); price alerts decided atomically with row locks (M3, H1).
- **Orchestration (O and QR rows):** lock per supplier and domain with a 60 s lease heartbeat and a lease check before every apply (M2, AG8-23); per-run connector context with the run's abort signal and the supplier's own rate limiter (M1); honest run status (never `succeeded` after a fetch error, abort or lost lock); manual sync answers 202 and runs in the background (L3); reliability metrics and the 11-rule quality score `q1.2026-11-27`.
- **Admin API and CLI (A rows):** admin-only routes with the fail-closed `supplier_admin_ip` limiter and strict bodies; 401 without auth or with a publishable key, 404 under `/store` (integration-tested); price-alert and match decisions need a user actor (403 for API keys).
- **End-to-end test E-01:** `supplier-pipeline-real.spec.ts` drives a fixture supplier through registry, real connector, catalogue, stock, cost and run report on the real database, with no test double for the ports (#60, CI green on `fd314cd`). Fixture only, not a live integration.
- **Carried-in QA (Q rows):** stripe-checkout, order-access, checkout lib, store routes, notifications, workflow hooks, subscribers and jobs all have enforced coverage thresholds of 95 % or more (`apps/backend/jest.config.js`), plus property tests for money code (#47, #52).

## E. Features not implemented
- **Live supplier connection (LIVE-04):** Blocked on the owner. Needs a named supplier, its terms, credentials stored as secrets on a server, and owner approval. No supplier was contacted.
- **Supplier ordering, payment or any supplier commitment:** out of scope and forbidden without approval.
- **Selling-price changes from cost:** deliberately absent. Pricing belongs to PROMPT-006/007 behind lifecycle approvals.
- **Remote image rendering in the storefront (R-030):** deferred to PROMPT-007.
- **Distributed (Redis) supplier rate limiter:** per-process only (L6, accepted Low, section H).
- **Coverage thresholds for the new supplier folders:** not yet enforced (AG8-17, R-034, section I).

## F. Verified acceptance criteria
| Programme gate | Result | Evidence |
|---|---|---|
| No critical security issues open | Met | [security-review.md](security-review.md): no Critical, High or Medium open after the SEC-02 final pass on #60 |
| No checkout regression | Met | Stripe TEST E2E and `stripe-gate` green on every merged head and on `main` `14945bc` (section G) |
| Provenance kept | Met | Ownership by `sup-<supplier>:` external IDs; provenance fields on links; `source_path: "unreported"` rule (contract v1.3; #54 tests) |
| Supplier and selling price never conflated | Met | Cost only in `supplier_offer`; `prices: []` from supplier runs; security review "selling prices never written" (#49, #54) |
| No bypass of validation or publication | Met | Supplier profile forces `publish: false` and refuses feed `status`; canonical validation before every apply |
| No spend or customer messages | Met | No paid service, no supplier contact, no customer message; AI budget €0 untouched |

## G. Test and CI evidence
CEO-verified by reading the GitHub check runs.
- Every PR in section M merged with all checks green on its exact head (D-019). The CI suite is `docs`, `secrets`, `workflow-lint`, `tooling-tests`, `stack`, `backend-integration`, `e2e` (Stripe TEST) and `stripe-gate`.
- #60 (wiring and E-01) at `fd314cd`: 8 of 8 checks green before merge.
- **REG-01, `main` after the final merge `14945bc`:** all 8 checks green (docs, secrets, workflow-lint, tooling-tests, stack, backend-integration, e2e with Stripe TEST, stripe-gate), CEO-verified from the check runs on 2026-12-02. Existing catalogue, checkout, payment, notification and E2E tests are therefore still green.
- Two failures were caught by CI and fixed before merge, not waived: H1 (two integration tests timed out on #49 `d479882`), and the #49 fixture that imported a `sup-` source under the operator profile after `main` was merged in.
- Not run: no live supplier, no real server, no Arm run (R-014). The CEO did not run the suites locally (the container has Node 22, the repo needs Node 26), so test results come from CI only.

## H. Security review
Full record: [security-review.md](security-review.md) (AG-004-07, read-only, independent of the authors).
- **Findings and outcome:** M1 shared HTTP client (fixed in #48, closed in #60), M2 lock lease during apply (fixed), M3 price-alert race (fixed), H1 lost transaction context on the M3 fix (caught in CI, fixed), M4 shared source namespace (fixed by the `sup-` namespace, contract v1.3). L1 to L5 fixed.
- **Checked and fine:** SSRF controls, size, parsing and timeouts, secrets handling, feed-file path safety, admin-only API, stock and cost ownership checks, images never downloaded.
- **Open Lows (accepted for PROMPT-004, follow-ups named):**
  - `createSecretResolver(env, supplierId?)` still allows an unbound resolver. The only production caller always binds it. Follow-up: make `supplierId` required (assigned to the AG-004-06 test follow-up PR).
  - The apply phase is not abortable on lease loss; the run row is protected (accepted design).
  - L6, per-process supplier rate limiter: up to two times the configured rate across server and worker (accepted until Redis is needed).

## I. Risks
Register: [risks.md](../../registers/risks.md). Dispositions at the end of PROMPT-004:
- **R-023** (`ajv`): **MITIGATED.** Override to 8.20.0 (#47); Dependabot alert 1 fixed 2026-12-01 00:39.
- **R-025** (one unexplained E2E failure): **MITIGATED.** It has not recurred in any E2E run since PROMPT-003, including every PROMPT-004 merge. Reopen if it recurs.
- **R-032** (money and order coverage): **MITIGATED** for the original scope by enforced thresholds (#47). New supplier code is tracked separately as R-034.
- **R-033** (`cross-spawn`, Windows-only, dev tooling): **OPEN** until the override on or after 2026-12-12.
- **R-034 (new):** the supplier folders have no enforced coverage threshold yet (AG8-17). Mitigation: QA measures them and sets thresholds at the measured floor, never lower than measured.
- **R-014, R-026, R-027, R-030, R-031:** unchanged (owner-blocked, deferred or accepted).

## J. Owner decisions
- No new owner decision was needed inside PROMPT-004. Contract choices D1 to D3 (stock ordering and snapshots) were CEO decisions recorded in contract v1.2, within the owner's delegated detail choices.
- **Owner-confirmed inputs used:** free options only, AI budget €0, no server for now (2026-11-27), D-019 merge rule, and the owner's 2026-12-01 Claude–Codex handoff (Codex owned the #60 wiring). That handoff has no decision-register entry yet; it is pending the owner's answer on Codex's permission class (AG8-57, PR #64) and will be linked here once recorded.
- **Needed later (not blocking this report):** choice of a first real supplier and approval of its terms and credentials (LIVE-04).

## K. External services not connected
No supplier API, supplier feed host, server, object storage, email provider outside CI, AI provider or ad platform is connected. Stripe stays TEST only, in CI. `SUPPLIER_API_HOSTS` and `SUPPLIER_FEED_HOSTS` are empty by default, so the HTTP client reaches nothing until an operator configures a host.

## L. Costs
€0 spent. No paid service, subscription or AI call. Token and compute figures are not available to the CEO and are not reported (D-023: never fabricate them).

## M. Commits and pull requests
All merged by the CEO under D-019 (merge commit, green CI on the exact head, review done, CEO acceptance), each reported to the owner. AG-004-08 approved #49 at `95de668` and #54 at `e0cbba3`; the merged heads `77e638f` and `af5b99e` add only the CEO's merges of `main` (conflicts only in the `medusa-config.ts` module list, all four supplier modules kept) and, on #49, a 4-line fixture fix for M4. AG-004-08 re-checked both with a remerge diff after the resolutions.

| PR | Merge | Head | Content |
|---|---|---|---|
| #44 | `22d2bca` | `450cd95` | Supplier pipeline contract v1.0, shared types, briefs, audit |
| #45 | `11106b2` | `137b0c6` | Programme baseline, lifecycle contract v0.1, master checklist |
| #47 | `1a59795` | `813fee0` | Money and order coverage ≥95 %, thresholds, property tests, ajv override |
| #46 | `0e6ad25` | `2f29a14` | Normalisers and canonical validation |
| #51 | `2a6a0af` | `beae965` | Contract v1.2 (D1 to D3), lifecycle v0.2 |
| #52 | `dfac95f` | `a066c28` | QA follow-ups AG8-15..17 |
| #53 | `3261972` | `210522a` | Secret reference separator (AG8-32) |
| #50 | `7486fc8` | `d460209` | Registry, safe HTTP client, connectors |
| #56 | `4243a80` | `ef1532d` | Contract v1.3, `sup-` namespace (M4) |
| #55 | `8714252` | `bc607c3` | Secret-ref names and supplier IDs (AG8-33) |
| #48 | `0d03101` | `42b608b` | Orchestration, scheduler, metrics, quality score, admin API |
| #54 | `e68f218` | `af5b99e` | Catalogue links, import v1.4 supplier profile, mapping |
| #49 | `4433989` | `77e638f` | Stock and cost sync |
| #57 | `604a54b` | `fa70994` | AG-004-03 completion report |
| #59 | `680e1f0` | `defb499` | `glob` override; R-033 deferred |
| #60 | `14945bc` | `fd314cd` | Real port wiring and E-01 (Codex) |

## N. Agent contributions
Completion reports in this folder. Counts and claims in them are agent-reported unless repeated here with evidence.
- **AG-004-02 QA:** #47, #52, #59 ([report](AG-004-02-report.md)).
- **AG-004-03 registry and connectors:** #50, #55, #57 ([report](AG-004-03-report.md)).
- **AG-004-04 normalisation and mapping:** #46, #54 ([report](AG-004-04-report.md)).
- **AG-004-05 stock and cost:** #49 ([report](AG-004-05-report.md)).
- **AG-004-06 orchestration and admin:** #48 ([report](AG-004-06-report.md)); a test-only follow-up is open (section R).
- **Codex (OpenAI), under the owner's handoff:** #60 wiring and E-01, coordinated on issue #63.
- **AG-004-07 security review** and **AG-004-08 code and architecture review:** read-only, section O.
- **CEO:** contracts #44, #45, #51, #53, #56; merge-conflict resolutions on #49 and #54 (keeping every module); merges and checklist.

## O. Reviewer findings
- Code and architecture: [code-review-round-1.md](code-review-round-1.md) and [code-review.md](code-review.md). The ten Medium findings (AG8-01, AG8-02, AG8-09, AG8-10, AG8-20, AG8-23..25, AG8-30, AG8-34) were fixed and re-verified. AG8-04 (Info, `in_stock` with quantity 0): the CEO leaves it as is, because section 8 of the contract maps it to level 0, which is safe. AG8-08 was resolved in #54. AG8-17 became R-034.
- Security: [security-review.md](security-review.md), summarised in section H.

## P. Checklist totals and unresolved rows
After this report's checklist update, stage `PROMPT-004` (106 rows): VERIFIED for every build, review, regression and report row once this PR merges; BLOCKED: LIVE-04, X-R-014, X-R-026, X-R-027; NOT STARTED (deferred to PROMPT-007): X-R-030; ACCEPTED RISK: X-R-031. The live counts are on the [checklist](https://claude.ai/artifact/G7eAEtKYfh8Eo61uz9NxM5).

**REG-01 record (`main` `14945bc`):** 8 of 8 checks green (section G); recorded on the checklist row REG-01.

## Q. Limitations
- Fixture suppliers only; real supplier behaviour (formats, rate limits, error codes) is not known and was not invented.
- No deployment and no Arm run.
- The quality score, reliability metrics and research export rank data but decide nothing; nothing is published automatically.
- The CEO relied on CI and on the reviewers' code reading; no suite was run locally by the CEO.

## R. Follow-ups carried forward
1. AG-004-06 test-only PR: adapter tests, lock-wait `afterEach`, required `supplierId` in `createSecretResolver`.
2. R-034: supplier-folder coverage thresholds at the measured floor (QA).
3. R-033 override on or after 2026-12-12.
4. LIVE-04 when the owner chooses a supplier.

## S. Readiness verdict
**READY WITH DISCLOSED EXCEPTIONS.**
- The pipeline acceptance criteria are met on `main` with fixtures: Implemented, Tested in CI including the real-database E2E test E-01, and Independently verified by both reviewers.
- No Critical, High or Medium finding is open. Three Lows are accepted and named.
- Exceptions: no live supplier (owner-blocked), supplier-folder coverage thresholds not yet enforced (R-034), carried-in owner-blocked risks unchanged.
- No production deployment, real customer, supplier commitment, selling-price change or spend happened.

## T. Next stage
PROMPT-005 (product research) is already running on the frozen lifecycle contract v1.1 (#58, #62) with the lifecycle module merged (#61) and the research module in review (#65). Its stage report follows in `docs/org/reports/PROMPT-005/FINAL-REPORT.md`.

## Change log
- 2026-12-01 programme CEO: created.
