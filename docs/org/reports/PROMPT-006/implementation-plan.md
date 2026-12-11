# PROMPT-006 product validation: implementation plan

Status: approved (owner, 2026-12-11, D-030)
Owner: CEO (lead session)

This plan covers lifecycle state 5, the checks a product must pass before the owner can approve it for launch. The frozen rules are in [product-lifecycle.md](../../../architecture/product-lifecycle.md) section 7.1, which wins over this plan where they differ.

**Source limit.** The original PROMPT-006 text is not in the repository or on the owner's Mac. This plan uses product-lifecycle.md (sections 1-6 and 9 authoritative, 7 draft) and the 18 checklist rows V6-01 to V6-18. If the owner still has the original text, compare it in wave 0.

## 1. Outcome
For each evaluated product (state 4), a run carries out 11 stages of checks and stores every result with its evidence. If all mandatory checks pass, the product moves 4 → 5. If something it depends on changes later, the validation expires and the product moves 5 → 3. Validation never publishes, changes a price or contacts a supplier.

## 2. Owner decisions (all recommendations accepted, D-030)
| ID | Question | Recommendation | Consequence |
|---|---|---|---|
| P6-01 | Lowest acceptable margin after supplier cost, shipping and payment fees | 20 % of the price excluding VAT: below 20 % fails, 20-30 % passes with a warning | No approved margin rule exists. Without one the commercial stage stays `blocked` |
| P6-02 | May the calculation remove VAT with the test rates (NL 21 %, DE 19 %, D-021)? | Yes, for validation only, labelled `TEST CONFIGURATION` in every result | Selling prices include VAT. A supplier cost without VAT cannot be compared otherwise, so those products stay `blocked`. This is not tax advice, and real sales still need an approved VAT policy |
| P6-03 | May shipping cost and payment fees be amounts an admin enters? | Yes, stored as `assumed` with who and when; the check then passes with a warning at best | No verified source exists for either. The draft contract asks for `verified` costs only, so this needs a contract change |
| P6-04 | Who confirms safety, legal and brand/IP status? | A signed-in admin confirms each product, with a reason code. Never a supplier, job or AI | Already the rule in section 5.2; this confirms the manual work per product |
| P6-05 | May the backend fetch supplier images to check them? | Yes, only from hosts the owner lists in `CATALOGUE_IMAGE_HOSTS`, through the existing safe HTTP client, storing facts and not files | The list is empty by default. Without it, products with remote images stay `blocked`; local demo images still work |

## 3. Gaps found, with the proposed contract rule
1. **Edits in Medusa do not expire a validation.** The current triggers are supplier content hash, sellability, cost, currency and rule version. An admin could validate a product, then change its title, images or selling price, and the validation would still count. Add a trigger: the hash of the Medusa content and prices the checks read.
2. **Accepting a cost alert creates no sync event.** Subscribing to sync events alone would miss it. Compare stored and current dependencies on every read that relies on eligibility, after sync runs, after an alert is accepted, and in a scheduled sweep. The read is the guarantee; the others only make it faster.
3. **Research does not move a product out of state 5.** `scoreCandidates` moves only states 3 and 4, so a validated product that is later disqualified stays validated. Make "latest research score has no disqualifier" a validation dependency. No change to research code.

Defaults the lead will apply unless the owner objects:
- Age alone does not expire a validation (section 2). Stale stock or cost gives `blocked` during a run, and PROMPT-007 must check freshness again before publication.
- Cost movement is measured against the cost stored in the run, in truncated basis points, and must be strictly greater than the supplier's alert threshold. This matches the existing alert code.
- A change in whether the cost includes VAT counts as a cost change.
- A pending cost alert gives `blocked` during a run. It does not expire an existing validation, because the current cost has not changed, but the result shows a warning.
- `requires_owner_approval` does not count as passed.

## 4. Checks (`validation-v1`)
Every check is mandatory unless marked (W), which can only warn. Missing evidence gives `blocked`, not `failed`. `ai_suggested` never passes a mandatory check, and `supplier_reported` never passes stage 9.

| # | Stage | Passes when |
|---|---|---|
| 1 | Data | Link not quarantined; quality score present and at least 40; no research disqualifier |
| 2 | Supplier | Supplier `active`; last 5 finished runs not all failed; every value traces to a run. (W) health `degraded` |
| 3 | Identity | Every variant maps to one Medusa variant; SKUs valid and unique; a GTIN, when present, has a valid check digit; no open duplicate match. (W) no GTIN |
| 4 | Image and content | NL and DE title and description present; option values complete and unique per variant; images reachable, allowed format, size within limits; no HTML, contact details or links in text. Flagged claims (health, "certified", "guaranteed") give `requires_owner_approval` until an admin confirms them for the current text |
| 5 | Market | EUR price for every variant in both NL and DE; product in the category tree |
| 6 | Commercial | Formula in section 5 meets P6-01 for every variant and market; no pending cost alert |
| 7 | Inventory | Stock `in_stock` and fresh for at least one variant; Medusa tracks stock for every variant. (W) some variants out of stock |
| 8 | Shipping | Shipping cost known or entered for NL and DE; a shipping option exists per market. Always a warning while it is the demo option |
| 9 | Legal screen | Safety, legal and IP each confirmed by an admin for the current content hash |
| 10 | Presentation | Every image can be shown by the storefront (R-030); NL and DE content resolves without falling back to the other language |
| 11 | Readiness | Stages 1-10 have no `pending`, `failed`, `blocked`, `expired` or `requires_owner_approval` mandatory result |

## 5. Commercial formula (`contribution-v1`)
Integer minor units only, calculated per variant and market:

    net_price    = round_half_up(gross_price * 10000 / (10000 + vat_bp))      P6-02
    net_cost     = supplier cost excluding VAT (a cost that includes VAT is blocked)
    payment_fee  = ceil(gross_price * fee_bp / 10000) + fee_fixed             P6-03
    contribution = net_price - net_cost - shipping_cost - payment_fee
    margin_bp    = trunc(contribution * 10000 / net_price)

A missing or stale input, a currency other than EUR or an unknown VAT basis gives `blocked` with the input named. Returns, advertising and overhead are listed as "not included" in every result, so the margin is not presented as profit. VAT on a cost that includes VAT depends on the supplier's country, so that case stays `blocked`.

## 6. Design
- **Module `product_validation`**: `validation_run` and `validation_result` as drafted in section 7, plus `dependencies` (the values expiry compares) and `input_hash` on the run. Add append-only `validation_attestation {id, link_id, kind: safety|legal|ip|claims, decision, reason_code, content_hash, decided_by, decided_at}`. Runs are append-only; expiry is stored once and never removed.
- **Pure rules in `src/lib/validation/`**: inputs in, results out, no database or network. Image facts are collected before the rules run.
- **One run per link at a time**, under a lock. Inputs are read again before the 4 → 5 transition; if they changed, the run ends without a transition.
- **Admin routes only**, under `/admin/ac/validation`: start runs, list and read runs, read eligibility, record an attestation. Attestations follow the approval rule: signed-in user only, API keys get 403.
- **No new technology.** Image format and size are read from the file header with a byte limit.

## 7. Waves
At most three workers at once. Each file has one owner. The lead owns `product-lifecycle.md`, `medusa-config.ts`, `middlewares.ts`, `.env.example` and `package.json`.

| Wave | Task | Owner | Files | Covers |
|---|---|---|---|---|
| 0 | Freeze section 7, record decisions, add shared types and test fixtures | Lead | contract, decision register, `lib/validation/types.ts`, `__fixtures__/` | V6-01, V6-02 |
| 1 | A: module, migration, service | backend-worker | `src/modules/product-validation/**` | V6-01, V6-10 |
| 1 | B: rules for stages 1-5 and 7-11 | backend-worker | `src/lib/validation/rules/**` | V6-02, 03, 05, 06, 07, 11, 14 |
| 1 | C: commercial formula, property tests | backend-worker | `src/lib/validation/commercial/**` | V6-08, 09, 14 |
| 2 | D: image facts through the safe client | backend-worker | `src/lib/validation/images/**` | V6-04 |
| 2 | E: storefront shows allow-listed remote images | frontend-worker | `apps/storefront/**` | V6-13 |
| 2 | F: input loading, run, lifecycle transition, routes, CLI | backend-worker | `src/lib/validation/run/**`, `src/api/admin/ac/validation/**`, `src/scripts/validation-*.ts` | V6-01, 10, 11 |
| 3 | G: expiry and sweep | backend-worker | `src/lib/validation/expiry/**`, `src/jobs/validation-expiry.ts` | V6-12 |
| 3 | H: supplier feed to storefront test; existing payment, order, guest and email tests stay green | test-reviewer reports, lead writes | `integration-tests/http/validation*.spec.ts`, E2E | V6-15, 16 |
| 4 | Independent security and code review, stage report | reviewers who wrote none of it | `docs/org/reports/PROMPT-006/**` | V6-17, 18 |

One PR per wave. HTTP integration tests share a fixed port, so only one worktree runs them at a time. Files under `rules`, `commercial`, `images`, `run` and `expiry` do not import each other's internals, only `types.ts` and each folder's `index.ts`.

## 8. Tests that must exist
- Every mandatory check: one passing, one failing and one missing-evidence case.
- Property tests: margin never rises when a cost rises; amounts stay integers; a missing input never gives a pass; changing the order of inputs does not change the result.
- Expiry: each trigger with a control that must not expire, using Codex's fixture list. Include both sides of the cost threshold, an accepted alert, a Medusa title or price edit, and a later research disqualifier.
- Two runs at once on the same link, and data changing during a run.
- An API key cannot record an attestation; supplier or AI evidence cannot pass stage 9.
- Image fetch: private addresses, redirects to other hosts, oversized files, wrong file type.
- No test or run changes a selling price or publication status.

## 9. Risks
- **Few products may pass at first.** Entered costs, admin confirmations and an image host are needed per product. That is intended, but it is manual work.
- **Screening claims by keyword misses things.** It supports the admin's check in stage 9 and does not replace it. It is not legal advice.
- **Rollback.** Revert the wave's merge commit. The down migration drops validation tables, so check for stored confirmations first.

## Change log
- 2026-12-11 CEO (lead session): first draft for owner decision.
- 2026-12-11 CEO (lead session): approved with all recommendations; contract section 7.1 frozen.
