# PROMPT-006 product validation: final report

Status: final draft, waiting for the owner's acceptance
Owner: CEO (lead session)

Covers lifecycle state 5 as frozen in [product-lifecycle.md](../../../architecture/product-lifecycle.md) section 7.1, built to the [implementation plan](implementation-plan.md). Open work at the start of this step: [HANDOFF.md](HANDOFF.md), thread 1.

## 1. Outcome
A product that research has evaluated (state 4) can be validated by an admin or an API key. A run carries out the 11 stages of `validation-v1`, stores every result with its evidence, and moves the product 4 → 5 only when every mandatory check passes. If anything the run depended on changes, the run expires and the product moves 5 → 3. Validation never writes a price, a publication status or anything at a supplier. The storefront shows catalogue images only from its own `/demo/*.svg` files or from hosts listed in `CATALOGUE_IMAGE_HOSTS`.

## 2. Independent review (thread 1)
Reviewer: a session that wrote none of the PROMPT-006 code. Inspected at `8133542`: the run service (`run/run.ts`, `inputs.ts`, `hash.ts`, `dependencies.ts`, `medusa.ts`, commits `286278f` and `4bb65f0`), expiry (`expiry/check.ts`, `sweep.ts`, `medusa.ts`, `jobs/validation-expiry.ts`), the storage service and the admin routes, against section 7.1.

| # | Finding | Severity | Outcome |
|---|---|---|---|
| R-1 | A price list for customer groups was left out as "never for a guest". In Medusa 2.23.0 a guest cart carries the customer found by its email, with that customer's groups, in the pricing context (`get-variants-and-items-with-prices`). A live group list could lower a price without blocking the margin check, against section 7.1 ("any other EUR price that could apply to a customer"). A group price *rule* already blocked, so the two cases disagreed. | Medium | Fixed in `6a082e1`: group lists now block while live. Unit test moved from "does not matter" to "leaves out the pair" |
| R-2 | A run that throws after it started (database or lock error) stays `pending` in the run list. It never becomes the latest finished run, so eligibility and expiry are not affected. | Low | Left as is: finishing it as `blocked` would let a passing infrastructure fault demote a validated product. Worth a cleanup task |
| R-3 | `MAX_LINE_QUANTITY` (10) is copied in `run/inputs.ts` instead of imported from the store API. The values agree today. | Low | Left; a change to the cart cap must change both |
| R-4 | Automatic promotions can lower what a customer pays and were not read (known gap). | Medium | Fixed under D-031: new mandatory check `commercial.no_promotion` blocks while an automatic promotion could apply (not draft or inactive, campaign not ended, not shipping only, item rules not limited to other products), and those promotions are part of the price hash, so a new one expires a validated product. Unit tests per case; HTTP test: a shipping promotion keeps the product eligible, an order promotion expires it and a new run blocks |

Confirmed without change: one lock per link shared by runs and expiry; inputs read again and the lifecycle state checked again before the 4 → 5 transition; the lifecycle service refuses a transition from a state that moved meanwhile, so a race fails closed; storage refuses a finish after a later run started and a passing run without complete dependencies; cost movement uses truncated basis points and is strictly greater than the stored threshold; price list prices are read from the price table, and a draft or ended list is the only kind that does not block; a list that starts later blocks; the eligibility read never writes; attestations need an existing signed-in user and API keys get 403; the sweep pages through lifecycle events so a deleted link also expires.

Per section 7.1, shipping options, open duplicate matches, the quality score and the image host list are not dependencies. PROMPT-007 must check them again before publication.

## 3. Tests
Run in a cloud session on Linux, Node 26.15.0, Postgres 16, Redis 7, at `c8c254d` unless noted.

| Suite | Command | Result |
|---|---|---|
| Format | `pnpm format:check` | passed |
| Lint | `pnpm --dir apps/backend run lint`, `pnpm --dir apps/storefront run lint` | 0 errors (5 older warnings outside validation) |
| Typecheck | backend and storefront `typecheck` | passed |
| Backend unit | `pnpm --dir apps/backend run test:unit` | 2858 passed at `8133542`; the validation folder again after the fix: 1692 passed |
| Module integration | `pnpm --dir apps/backend run test:integration:modules` | 553 passed, 25 suites, at `8133542` |
| HTTP integration | `pnpm --dir apps/backend run test:integration:http` | 140 passed, 14 suites, at `8133542`; both validation specs again after the fix: 23 passed |
| Browser | `pnpm --dir apps/storefront run e2e` against a built backend and storefront | 18 passed, 8 skipped. The skipped ones are the Stripe journeys and the checkout perf sample: no Stripe test key in this session |

New browser tests (`apps/storefront/e2e/catalogue-images.spec.ts`): the image optimizer refuses an unlisted https host, plain http, localhost and a cloud metadata address; a product with an unlisted image shows its local image, and the unlisted host never appears in the product page or the catalogue; with a listed host configured, that image is served through the optimizer. The product is a copy of `demo-mug` with no stock, deleted afterwards.

The supplier feed to state 5 journey is the HTTP test "reaches state 5 and changes no price, status or supplier data" in `integration-tests/http/validation.spec.ts`; it runs the real supplier pipeline, back-fill, research and validation.

**Not run here:** the Stripe browser journeys (need the CI secret), Codex review and GitHub CI on the new head.

## 4. CI
Commit `8f4fc1e` adds the missing "Backend module integration tests" step to `e2e.yml` and sets `CATALOGUE_IMAGE_HOSTS` and `E2E_IMAGE_HOST` for the browser job. If the pushing login may not change workflows, that commit has to be added by the owner (see the PR).

## 5. Checklist V6-01 to V6-18
All rows are built and covered by the suites above. V6-15 (feed to state 5) is covered over HTTP, V6-16 (existing payment, order, guest and email tests) by the HTTP suite and the non-Stripe browser tests; the Stripe journeys still need a CI run. V6-17 and V6-18 are this review and this report.

## 6. Owner decisions still open
1. Native review of the Dutch and German checkout messages.
2. `supplier.recent_runs` passes after one to four failed runs in a row; is that acceptable?

## 7. Risks and rollback
Promotions that need a code are not checked: the storefront has no code field, but the Store API accepts a known code. Keep codes private until PROMPT-007 decides.
Few products will pass at first: each needs entered costs, three admin confirmations and, for remote images, a listed host. Keyword claim screening supports the admin's legal check and does not replace it. Rollback: revert the merge commit. The down migration drops the validation tables, so export stored confirmations first.

## Change log
- 2026-12-11 CEO (thread 1 session): first version after the independent review, browser tests and fix R-1.
- 2026-12-11 CEO (thread 1 session): R-4 fixed under D-031 (owner gave the lead permission to decide).
