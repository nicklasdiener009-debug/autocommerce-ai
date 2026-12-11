# PROMPT-009..015 Phase Zero baseline

Status: authoritative (programme lead, reconciled 2026-12-11 16:20-16:45 UTC against `main` at `134b2e5`)
Owner: CEO

Owner prompt section 3 and 115. Evidence classes as in the [operating instruction](../../prompts/OPERATING-INSTRUCTION-2026-12-11.md): **independently reproduced** (checked by this lead in this session), **recovered record** (a report on `main` says so; not re-run here), **agent-reported**.

## 1. Repository and CI (independently reproduced)
- `main` = `134b2e5` (merge of PR 90, REC-0002). Checks on that head: docs, secrets, tooling-tests, workflow-lint all success (doc-only change, so Stack CI and E2E did not trigger). PR 87 (dependency stack: Medusa 2.23.1, nodemailer, Next, vitest, setup-node) merged as `bdf22b8`.
- Open PRs: 86 (PROMPT-007 plan and wave 0, draft), 88 (PROMPT-008 plan and wave 0), 84 (spike, do not merge), Dependabot 73, 74, 76, 77, 79, 80 (superseded by PR 87 except 73, TypeScript 7, which typescript-eslint rejects).
- Branch protection is unavailable on the Free plan; D-019 stays procedural (R-006).

## 2. Previous stages (recovered record unless marked)
| Stage | Report on `main` | Verdict | Programme classification |
|---|---|---|---|
| PROMPT-000 organisation | `PROMPT-000/final-report.md` | READY WITH DISCLOSED EXCEPTIONS | Independently verified (restoration re-checked) |
| PROMPT-001 foundation | `PROMPT-001/FINAL-REPORT.md` | accepted | Independently verified (recovered record) |
| PROMPT-002 first slice | `PROMPT-002/FINAL-REPORT.md` | READY WITH DISCLOSED EXCEPTIONS | Independently verified (recovered record) |
| PROMPT-003 catalogue ops, staging, checkout hardening | `PROMPT-003/FINAL-REPORT.md` | READY WITH DISCLOSED EXCEPTIONS; staging and Ampere blocked (D-024) | Partially implemented (staging blocked) |
| PROMPT-004 supplier pipeline | `PROMPT-004/FINAL-REPORT.md` | READY WITH DISCLOSED EXCEPTIONS | Independently verified (recovered record) |
| PROMPT-005 research | `PROMPT-005/FINAL-REPORT.md` (PR 91) | READY WITH DISCLOSED EXCEPTIONS; F-1 open | Implemented, finding F-1 open (checklist P005-F1, own thread) |
| PROMPT-006 validation | `PROMPT-006/FINAL-REPORT.md` (PR 85) | accepted; owner items NL/DE review, `supplier.recent_runs` tolerance | Independently verified (CEO checked CI and merge) |
| PROMPT-007 launch, several stores | spike and plan only (PR 86, wave 1 branches) | in implementation | Partially implemented, awaiting verification |
| PROMPT-008 measurement | spike, plan v1.6 (PR 88), wave 1 branches | in implementation | Partially implemented, awaiting verification |
| Consolidated 004..008 report | none (`PROMPT-004-008/programme-baseline.md` only) | not written | Not implemented (missing evidence recorded) |

So the owner's statement that 004..008 are complete holds for 004 and 006, for 005 with an open finding, and not for 007 and 008. PROMPT-009..015 depend on 007 (`store_profile`, store prices, publication) and 008 (campaign section 8.2, measurement); the plan keeps those packages in wave 2.

## 3. Capability state relevant to 009..015 (independently reproduced by reading code on `main`)
| Area | State on `main` | Classification |
|---|---|---|
| Supplier integrations | Registry, safe HTTP client, CSV/JSON/REST catalogue connectors (`src/lib/supplier/`); no supplier order API anywhere | Catalogue: verified; ordering: not implemented |
| Catalogue ingestion, identity, provenance | `catalogue-import`, `supplier-catalogue`, `supplier_product_link`, lifecycle events | Verified (004) |
| Inventory sync, supplier pricing | `supplier-sync`, `supplier-offer`, cost history, alerts | Verified (004) |
| Research, scoring | `product-research`, `src/lib/research/` | Implemented, F-1 open |
| Validation | `product-validation`, `contribution-v1` | Verified (006) |
| Launch approval, multi-store | `lifecycle` approvals on `main`; `store-launch` only on 007 branches | Partially implemented |
| Marketing planning, analytics | 008 contract 8.1 on PR 88; `commerce-analytics` on worker branches | Partially implemented |
| Checkout, Stripe | Custom `stripe-checkout` provider, signed webhooks, live-key startup guard, TEST mode only (D-020) | Verified |
| Orders | Medusa orders, guest order access token (`order-access`), blocked guest order route, unreconciled payment detection job | Verified for checkout; no post-purchase operations |
| Refunds | `refundPayment` throws by design ("Refunds are not automated") | Not implemented (owner gate) |
| Fulfilment, shipping, tracking, returns | Demo shipping option only (D-021); nothing else | Not implemented |
| Notifications | Order confirmation and ops alert e-mails (nl-NL, de-DE), retries, Mailpit locally | Verified for order confirmation |
| Financial reconciliation | Only payment reconciliation backstop; no ledger | Not implemented |
| Exception queue | none | Not implemented |
| Customer service | none | Not implemented |
| Policy, budgets, autonomy, emergency pause | `AI_BUDGET_EUR` guard in `src/lib/ai/`; lifecycle approvals; nothing else | Not implemented |
| AI integration | `src/lib/ai/` with Disabled and Fixture providers only | Verified (disabled by design) |
| Owner control interfaces | Medusa admin, `/admin/ac/**` routes; no control centre | Not implemented |
| Infrastructure, backups | Staging design, runbook; no server (D-024); backups B2 planned (D-026) | Blocked (owner) |
| Security | Baseline, gitleaks, rate limits, webhook guard, store hardening guards | Verified for current scope |

## 4. Inherited risks carried into this programme
R-006 (procedural main protection), R-014 (Ampere untested, blocked by D-024), R-018 (test VAT/shipping mistaken for compliant), R-019 (NL/DE translations need native review), R-025 (unexplained E2E failure), R-026 (guest e-mail retention, owner decision open), R-027 (B2 card and Object Lock unverified), R-029, R-030, R-031 (notification and reconciliation backlog limits), R-032 (money and order coverage below 95 %), R-033 (`cross-spawn` advisory, dev only), R-034 (supplier coverage thresholds). Closed or mitigated items (R-016, R-017, R-020, R-021, R-024, R-028) are not reopened. New programme risks start at R-040 in [risks.md](../../registers/risks.md).

## 5. Owner decisions needed (grouped; none blocks wave 1)
1. Real supplier for ordering (which supplier, which documented API, account): blocks live supplier operations only; simulation proceeds.
2. Refund execution in Stripe TEST mode by the platform (currently forbidden by design): blocks AG-009-03 execution path; requests and approvals proceed.
3. Return and cancellation policy per market (legal review): blocks production use only.
4. Guest e-mail and support message retention (extends R-026).
5. Any ad channel, e-mail marketing provider or exchange-rate source: blocks live marketing and non-EUR markets only.
These are asked together when wave 2 needs them (prompt section 111), not now.

## Change log
- 2026-12-11 Created (Phase Zero).
