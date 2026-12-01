# PROMPT-004 code review round 1 (AG-004-08): PRs #46, #47 and lifecycle v0.1

Status: record
Owner: CEO

Copied into the repository on 2026-12-01 by the programme CEO from the reviewer's working file, unchanged apart from this header. Later rounds: [code-review.md](code-review.md).

Reviewer: AG-004-08 (R0, read-only). Date: 2026-11-30 UTC.
Heads reviewed: PR #46 `089ca06`, PR #47 `813fee0`, `main` `11106b2` (lifecycle v0.1).
Method: code read of every non-test file in #46, test titles/assertion counts for all spec files in both PRs, lockfile diff for #47, and execution of the #46 normalisers on Node 22 with type stripping (the repo's Node 26 toolchain is not installed here, so `pnpm check` and the suites were NOT run by the reviewer; rely on CI on the PR heads).

## Verdicts
- **PR #46: changes requested** for AG8-01 and AG8-02 (silent data corruption in attribute units). Lows may go to a follow-up.
- **PR #47: approve.** AG8-15/16/17 are non-blocking.
- **product-lifecycle.md v0.1:** fix AG8-09 and AG8-10 before sections 4 and 7 become authoritative.

## PR #46 (AG-004-04 normalise + canonical)
Module boundaries: clean. Imports are only `../contract`, sibling normalise/canonical files, `@medusajs/framework/zod`, `node:crypto` and `fast-check` (tests). Nothing from Stripe, notifications, order-access, store routes or storefront. No I/O.

| ID | Sev | Where | Scenario (verified by running unless noted) | Fix |
|---|---|---|---|---|
| AG8-01 | Medium | `normalise/attributes.ts:138` | `convertQuantity` treats both `.` and `,` as decimal separator and ignores the supplier's `decimal_separator`. A German feed `Gewicht: 1.500 g` gives `1.5 g`; `1,250 g` gives `1.25 g`. Contract 6.3 says never guess a separator. Weight feeds shipping and later validation. | Pass the supplier's `decimal_separator`/`thousands_separator` into `normaliseAttributes`; without config, an amount with a 3-digit group after the separator stays text with a warning. Add tests for `1.500 g` / `1,500 g` under both configs. |
| AG8-02 | Medium | `normalise/attributes.ts:206-211` | Unit conversion applies to any key that has no expected unit (`size`, `model`, `colour`, ...). `size: "18 M"` (baby size, months) becomes `{value: "18000", unit: "mm"}`. | Convert only for keys in `KEY_UNIT` and for `spec:*` keys; for other keys keep the text. |
| AG8-03 | Low | `normalise/text.ts:125-128, 216` | `&#65533;` / `&#xFFFD;` decodes to U+FFFD, which the raw-input check refuses. The output of `normaliseText("Bad &#65533; char")` throws `invalid_encoding` when normalised again, so `n(n(x)) = n(x)` breaks and re-validating a stored canonical record would quarantine it. The 400-run property test does not generate this entity. | `decodedChar` returns "" for 0xFFFD (or quarantines); add the entity to the property generator. |
| AG8-04 | Info | `normalise/stock.ts:72-78` | `in_stock` with quantity 0 is accepted. Safe today (section 8 maps it to level 0), but contradictory supplier data passes without a warning. | Add warning `conflicting_stock_hint`, or leave as is; CEO call. |
| AG8-05 | Low | `canonical/validate.ts:571-577` | A record quarantined by `validateProduct` does not reserve its external product ID or variant IDs, so a later record with the same ID is accepted. Contract 7.1 rule 4 says the later one is quarantined (first wins). | When the raw input has a pattern-valid `external_product_id` (and variant IDs), add them to the seen sets even on quarantine, and quarantine the later duplicate. Test it. |
| AG8-06 | Low | `canonical/schema.ts:42-43` | The strict locale record quarantines the whole product if a connector emits another locale (`en-GB`). Contract section 4 says other locales are kept in provenance, not mapped. (Code read.) | Either the validator drops unknown locales with a warning, or the contract says connectors must drop them; pick one and test it. |
| AG8-07 | Info | `canonical/validate.ts:386-394` | brand, manufacturer and category_ref are cut at 120 with only a warning; brand feeds `same_brand_mpn` matching. | Quarantine as `too_long`, or match on the untruncated value. |
| AG8-08 | Info | `normalise/attributes.ts:217` | Two supplier names that fold to the same `spec:` slug keep both values under one key (dedupe is on key+value+unit). | The mapping PR must decide how duplicate keys map to Medusa. |

Positives: money is bigint end to end with no floats, bounded, and the separator regex is strict. GTIN is correct and checked against an independent implementation in 2,000 runs. Prototype-safe lookups throughout. HTML is stripped to a fixpoint with a depth cap. Bidi and zero-width characters are removed. The error list is capped. Tests are behavioural.

## PR #47 (AG-004-02 tests, thresholds, ajv override)
| ID | Sev | Where | Finding | Fix |
|---|---|---|---|---|
| AG8-15 | Low | `package.json` overrides, `pnpm-lock.yaml` | The override is scoped to `@rushstack/node-core-library>ajv`, but the lockfile holds one ajv 8 instance, so all ajv 8 consumers move from 8.13.0 to 8.20.0 (`ajv-formats`, `ajv-draft-04`, `@hookform/resolvers` as an optional peer inside the Medusa dashboard), uri-js is replaced by fast-uri, and the `@medusajs/medusa` peer hash changes. No app code imports ajv, and the dashboard uses zod resolvers, so the runtime effect is a semver-minor bump of a build/validation library: low risk. | State the effective scope in the PR body. CI `pnpm build` (admin bundle) on the PR head is the evidence; no code change needed. |
| AG8-16 | Low | `src/api/__tests__/status-route.unit.spec.ts` (new last test) | The title says a missing `order_ref` "counts as a failed lookup", but the test asserts only the 404. | Assert the count (for example `STATUS_REF_RATE_LIMIT=1`, then a second request gets 429) or rename the test. |
| AG8-17 | Info | `apps/backend/jest.config.js` | `test:unit` always runs with `--coverage`, so a focused run of one spec file fails the 100 % thresholds. `src/lib/supplier/**` has no threshold yet. | Document `--coverage=false` for focused runs. Add supplier folders once #46 merges. |

Test quality: I checked assertion counts for all 13 spec files, and read `status-route` in full and the weak-looking assertions in `subscribers-jobs`. The assertions check states, masked output, logs, emitted events and the absence of calls. I found no expect-less or coverage-only tests in what I read. Thresholds equal the measured value rounded down, as documented, and the exclusion reasons in testing-strategy.md are plausible. I did not re-measure coverage.

## product-lifecycle.md v0.1
| ID | Sev | Section | Finding | Fix |
|---|---|---|---|---|
| AG8-09 | Medium | 2, 4, 9 | `lifecycle_event` and `approval` belong to the 007 module `store-launch`, but stages 004 to 006 must write transitions for states 2 to 5, and 006 produces `requires_owner_approval`. Those stages ship before 007 exists, so the dependency is inverted. | Move `lifecycle_event` and `approval` into a small shared module (for example `src/modules/lifecycle/`) built at the start of 005, or say explicitly how 004 to 006 record transitions before 007. |
| AG8-10 | Medium | 4 | The section says "only an authenticated Medusa admin request writes `decided_by`". Medusa admin routes also accept secret API keys (actor type `api-key`), which a job or agent tool could hold, so an agent could grant an approval. | Require `auth_context.actor_type === "user"` for decisions, reject API-key actors, and add a test for it. |
| AG8-11 | Low | 2 | Any change to stock expires the validation. Stock changes on every sync, so validations churn and state 6 is rarely reachable. | Define which changes count: stock state crossing in/out, a cost change beyond a threshold, or a `content_hash` change. |
| AG8-12 | Low | 3 | `verified` means "from supplier data", but supplier data is untrusted (supplier-pipeline 1.2). A supplier-claimed certification would count as verified. | Rename it `supplier_reported`, or define verified as "recorded from source, not independently checked", and do not let mandatory safety or legal checks pass on supplier claims alone. |
| AG8-13 | Low | 4 | `approval` has the decision `expired` but no `expires_at`, and nothing binds it to a validation run. | Add `expires_at` and `validation_run_id`; publication re-checks `evidence_snapshot_hash`. |
| AG8-14 | Info | 8 | A daily-rotating random `session_ref` stored in the browser is still a pseudonymous identifier under ePrivacy/GDPR in NL and DE. | Keep the owner consent decision as a hard gate before any storefront event collection, test stores included. |
