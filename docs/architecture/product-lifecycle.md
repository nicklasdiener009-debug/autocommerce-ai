# Product lifecycle: programme contract (PROMPT-004 to PROMPT-008)

Status: authoritative for sections 1-4 and 9; sections 5-8 are DRAFT interfaces (CEO, 2026-12-01, v0.2, after code review AG8-09..14). A stage's section becomes authoritative (v1.x) before that stage's implementation starts.
Owner: CEO

One connected system: a supplier record moves through a traceable lifecycle, and each transition has explicit requirements, stored evidence, an owner and an approval control. This document is the shared contract every PROMPT-005..008 workstream builds against, so parallel agents do not invent incompatible versions. PROMPT-004 details stay in [supplier-pipeline.md](supplier-pipeline.md). Only the CEO changes this file; a workstream that finds it wrong stops that part and asks the CEO.

## 1. Principles (all stages)
1. **Medusa stays the only catalogue and order system** ([ADR-0002](adr/ADR-0002-architecture-style.md)). Lifecycle modules store only what Medusa has no place for: research, validation results, launch packages, approvals, publication history, analytics events and campaign plans. No parallel product table; references are string IDs (`product_id`, `variant_id`, `supplier_id`, link IDs), never cross-module foreign keys.
2. **No stage trusts an unverified earlier stage.** Each stage reads the previous stage's persisted, versioned output, never an agent's claim.
3. **Deterministic first.** Scores, validation rules and reports are pure functions of stored inputs plus a versioned rule set. AI is optional, isolated behind an interface and disabled by default (section 6). AI budget is EUR 0 until revenue.
4. **Unknown is a value.** Missing evidence is stored as `unknown` with a reason; it is never filled with a guess. Every field that could be guessed carries an evidence class (section 3).
5. **Humans decide what customers see or pay.** No automatic publication, selling-price change, supplier order, customer message, campaign activation or spend. Approvals are recorded by an authenticated admin user (section 4); an AI agent or a job can request an approval but never grant one.
6. **Everything is auditable and reversible** through the application (publication history, rollback actions), never by manual database edits.

## 2. Lifecycle states
A lifecycle record is keyed by the PROMPT-004 link (`supplier_product_link.id`, which identifies one supplier product and, once created, its Medusa `product_id`).

| # | State | Produced by | Stored in (module, owner stage) | Gate to enter |
|---|---|---|---|---|
| 1 | Supplier record | connector run | run report (004) | connector validation |
| 2 | Normalised product | normalisation + mapping | `supplier_product_link`, Medusa draft product (004) | canonical validation passed, not quarantined |
| 3 | Research candidate | candidate generation | `product_research` (005) | state 2, product draft exists, data-quality score stored |
| 4 | Evaluated opportunity | scoring | `research_score` (005) | no disqualifier; score + evidence stored |
| 5 | Validated product | validation run | `product_validation` (006) | all mandatory checks `passed` or `passed_with_warnings`; none `failed`/`blocked`/`expired` |
| 6 | Approved launch candidate | owner approval | `launch_package` (007) + `approval` (`lifecycle`) | validation not expired; launch package complete; owner approval recorded |
| 7 | Published product | publication action | Medusa product status + sales channel; `publication_event` (007) | approval for that store; publication enabled for that store (default off) |
| 8 | Measured product | analytics | `commerce_event`, aggregates (008) | published (or controlled test data) |

Transitions are append-only events in the shared `lifecycle` module (section 9; `lifecycle_event`: `{id, link_id, product_id?, store_id?, from, to, at, actor_type: system|admin|agent, actor_id, evidence_ref, rule_version}`) written through the `lifecycle` service by the module that owns the stage. A record can move back (for example 5 → 3 after supplier data changes, 7 → 6 on unpublish); it can never skip a gate. A validation expires (006 subscribes to the PROMPT-004 sync events) only on a change it depends on: the link's `content_hash` changes, the stock state crosses between sellable (`in_stock`) and not sellable, a supplier cost change beyond the supplier's alert threshold or a currency change, or the validation rule version changes. Ordinary stock quantity updates do not expire it (AG8-11).

## 3. Evidence classes
Every research input, validation result and report field carries one of: `verified` (checked by the platform itself, for example computed from Medusa records, an image that loaded, a GS1 check digit; with a source reference and timestamp), `supplier_reported` (recorded from supplier data, which is untrusted: never enough on its own to pass a mandatory safety, legal or certification check; AG8-12), `estimated` (formula over verified inputs, formula ID stored), `assumed` (an operator-entered assumption, with who and when), `unknown` (with a reason), `ai_suggested` (never treated as a fact; cannot satisfy a mandatory check). Reports print the class next to each value.

## 4. Approvals and permissions
- **Approval record** (`approval`, shared `lifecycle` module, used by 005-008): `{id, subject_type: launch|publication|price|campaign|policy, subject_id, store_id?, validation_run_id?, requested_by (actor), requested_at, expires_at, decision: pending|approved|rejected|expired, decided_by (admin user id), decided_at, note, evidence_snapshot_hash}`. Only an authenticated Medusa admin request whose `auth_context.actor_type` is `user` (a person signed in to the admin), with an explicit decision body, writes `decided_by`; requests authenticated with a secret API key (`actor_type` `api-key`) are rejected with 403, and a test proves it (AG8-10). Jobs, subscribers and agent tooling have no code path that sets `approved`. An approval past `expires_at`, or whose `evidence_snapshot_hash` no longer matches the current launch package or validation run at the moment of publication, is treated as `expired` and publication is refused (AG8-13).
- **Admin only.** Every lifecycle route lives under `/admin/ac/**` (Medusa admin auth + the shared rate limiter); nothing under `/store` except the analytics collection endpoint (section 8), which accepts events only.
- **Owner-controlled decisions** (constitution, PROMPT-004..008 section 15) are approval subjects; building a feature never enables it. Store publication, campaign activation and any automatic policy are off by default and need a recorded owner decision (D-number) to turn on.

## 5. PROMPT-005 research (DRAFT)
- Module `product_research` (`src/modules/product-research/`): `research_candidate {id, link_id, product_id, supplier_id, status: candidate|evaluated|disqualified|archived, duplicate_of?, created_from_run_id}`, `research_score {id, candidate_id, scoring_version, inputs (with evidence class), weights, components, total (integer 0..10000), confidence: high|medium|low, missing[], disqualifiers[], reasons[], computed_at}`, `research_report {id, scoring_version, generated_at, candidate_ids, body_json}`.
- Pure scoring in `src/lib/research/` (rule sets versioned like `quality/rules.ts`); disqualifiers (safety, legal/IP, supplier failing, data quality below threshold, missing mandatory data) override any score.
- Inputs only from PROMPT-004 data (link, offer, cost history, quality score, reliability metrics) plus operator-entered assumptions. No web scraping, no market data purchase; demand, competition and conversion are `unknown` unless an approved source exists.
- Duplicate detection reuses `supplier_match_candidate` (004) and never merges.

## 6. AI abstraction (DRAFT, used by 005, 006, 008)
`src/lib/ai/`: `AiProvider { id, generate(request: {task, schema, inputs}) → {output, model, provider} }`, with only `DisabledProvider` (throws `ai_disabled`) and a `FixtureProvider` for tests. Config `AI_PROVIDER` (empty = disabled). A budget guard refuses any provider whose configured cost is not 0 while `AI_BUDGET_EUR` is 0. Inputs are product data only; a guard rejects payloads containing customer fields (email, address, name, phone, order IDs). Outputs are stored as `ai_suggested`. Core commerce code never imports `src/lib/ai/`.

## 7. PROMPT-006 validation and PROMPT-007 launch (DRAFT)
- Module `product_validation`: `validation_run {id, product_id, link_id, store_id?, rule_version, started_at, finished_at, status}`, `validation_result {run_id, check_id, stage (1-11 of PROMPT-006 6.1), mandatory, status: pending|passed|passed_with_warnings|failed|blocked|requires_owner_approval|expired, evidence, message}`. Eligibility = every mandatory check passed (or passed with warnings) in the latest unexpired run. Commercial checks use explicit formulas over `verified` cost inputs; missing costs give `blocked`, never an assumed zero. No tax rules are invented: VAT stays the D-021 test configuration until an owner decision.
- Multi-store (007): one Medusa store, several **sales channels**, each with its own publishable key and storefront configuration; `store_profile {id, sales_channel_id, market, currency, locales, publication_enabled (default false)}`. Store-specific selling price uses Medusa price lists/rules per sales channel or region (to be confirmed by a PROMPT-007 spike before freezing; no new technology). Publication = add the product to the sales channel and set it published, only through the publication service with an approved `approval`, writing `publication_event`; rollback = recorded inverse action.

## 8. PROMPT-008 measurement and growth (DRAFT)
- First-party events only (no third-party analytics, no new service): `commerce_event {id, type, store_id, occurred_at, session_ref (random, rotates daily, not a cookie identifier of a person), product_id?, variant_id?, cart_ref?, order_ref?, value_minor?, currency?, source: server|storefront, properties (allow-listed keys)}`. Server-side events (order created, payment completed, refund) come from existing subscribers; storefront events through `POST /store/ac/events` (rate-limited, schema-validated, no IP or user agent stored, no email, address, name or payment data). Even a daily-rotating random `session_ref` is a pseudonymous identifier under ePrivacy/GDPR in NL and DE, so the owner's consent and retention decision is a hard gate before **any** storefront event collection, test stores included; until then only server-side order/payment/refund events from existing records are aggregated (AG8-14).
- Reports label every number `actual`, `estimated`, `incomplete` or `delayed`; no invented history.
- Campaigns: `campaign {id, store_id, market, objective, audience, products, channel, creative_refs, budget_proposal_minor, start, end, measurement_plan, approval_id, status: draft|approved|ended, results}`; there is no channel integration, so nothing can be activated or spend money. Drafted content is grounded in validated product fields and stored as `ai_suggested` or `draft`.

## 9. Module ownership and shared files
| Path | Owner stage | Notes |
|---|---|---|
| `src/modules/supplier*`, `src/lib/supplier/**` | 004 | [supplier-pipeline.md](supplier-pipeline.md) section 2 |
| `src/modules/product-research/`, `src/lib/research/` | 005 | |
| `src/lib/ai/` | 005 | 006 and 008 consume |
| `src/modules/product-validation/`, `src/lib/validation/` | 006 | |
| `src/modules/lifecycle/` (`lifecycle_event`, `approval`) | built at the start of 005 (first stage that records transitions after 004); CEO-arbitrated | 004 states 1-2 are back-filled from link rows and run reports; 005-008 write through its service (AG8-09) |
| `src/modules/store-launch/` (store_profile, launch_package, publication_event), `src/lib/launch/`, `src/lib/monitoring/` | 007 | |
| `src/modules/commerce-analytics/`, `src/modules/marketing/`, `src/lib/analytics/`, `src/lib/growth/` | 008 | |
| `medusa-config.ts`, `src/api/middlewares.ts`, `.env.example`, `package.json` | CEO-arbitrated | each workstream adds only its own entries |
| Migrations | the module's owner only | one migration set per module; never edit another module's migration |

Error convention for all stages: domain errors are `{code, message}` with stable snake_case codes, HTTP 400 for validation, 404 unknown ID, 409 state conflict (for example a gate not met), 423 lock contention; messages contain no secrets or personal data. Tests: unit for pure rules (with property tests where inputs are wide), HTTP integration for routes and modules, and one lifecycle test per stage that extends the previous stage's fixtures.

## Change log
- 2026-11-29 v0.1 (programme CEO): created for the integrated PROMPT-004..008 programme; sections 5-8 draft.
- 2026-12-01 v0.2 (programme CEO): code review AG8-09 shared `lifecycle` module for `lifecycle_event`/`approval`; AG8-10 approvals only by `actor_type` user; AG8-11 defined expiry triggers; AG8-12 `supplier_reported` evidence class; AG8-13 `expires_at`, `validation_run_id`, hash re-check; AG8-14 consent gate for all storefront events.
