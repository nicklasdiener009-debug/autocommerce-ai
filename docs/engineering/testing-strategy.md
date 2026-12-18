# Testing strategy

Status: authoritative
Owner: CTO role (AG-001-02 drafted)

Principle from the [constitution](../org/02-constitution.md): every deliverable has tests or a stated reason why it cannot be tested. Evidence beats claims ([verification](../org/procedures/verification.md)).

## Test levels
| Level | Scope | Speed | When it runs |
|---|---|---|---|
| Static checks | Formatting, lint, types, docs links | seconds | Locally, every PR |
| Unit | Pure logic, one module, fakes for I/O | seconds | Every PR |
| Integration | Module + real DB/queue/HTTP stub, adapters vs contract | minutes | Every PR (containerised) |
| Contract | Supplier, payment, ad-platform adapters against recorded/sandbox contracts | minutes | Every PR; sandbox nightly |
| End-to-end | Storefront → backend → order flow in a test environment | minutes | Before merge to main / nightly |
| Security | Dependency audit, secret/permission checks, abuse cases | minutes | Every PR where tooling is available |
| AI evaluation | Prompts/agents against fixed cases and rubrics | minutes | When prompts or models change |

## Coverage targets by risk (no single arbitrary number)
| Area | Risk | Target |
|---|---|---|
| Money, orders, refunds, tax, pricing | Critical | Every branch and edge case tested (aim ≥95% line, mutation-style reviews for refund/spend limits); property tests for amount arithmetic |
| Auth, permissions, agent tool limits, spending caps | Critical | Every allow/deny path tested, including negative tests; 100% of permission rules have a denial test |
| Personal data handling, deletion/export | High | All data flows tested; no PII in logs asserted by test |
| Supplier/payment/ad adapters | High | Contract tests for success, timeout, malformed, duplicate and partial-failure responses |
| Business logic (catalogue, content, fulfilment state machines) | Medium | ≥85% line, all state transitions |
| UI / storefront presentation | Medium | Critical user journeys end-to-end; component tests for logic; visual check for changes |
| Glue, config, scripts | Low | Smoke test; ≥70% where logic exists |
| Docs and repo tooling (now) | Low | `check_docs.py` tests for each check type; all CI commands pass |
Coverage is a floor for risky areas, not proof: a covered line without an assertion does not count. Targets are revisited when the stack and first modules exist.

## Rules
- A bug fix starts with a failing test that reproduces it.
- Tests are deterministic: no real network, no real money, fixed clocks and seeds, isolated state. Flaky tests are quarantined with a task and fixed within a week, never ignored silently.
- External systems are faked at the interface; sandbox accounts only in clearly marked contract tests, with credentials from the environment.
- Test data is synthetic; never production or customer data.
- AI-driven behaviour: assert on structure, limits and safety constraints (e.g. spend never exceeds the cap) rather than exact wording; keep evaluation sets in the repo.
- CEO may hold acceptance tests the implementer does not see ([verification](../org/procedures/verification.md)).

## Current commands (stack-independent)
```
python3 scripts/check_docs.py
python3 -m unittest discover -s scripts/tests -v
```
Both run in CI ([ci-cd](ci-cd.md)) on every PR. Local setup: [local-development](local-development.md).

## Stack test tooling (D-010)
| Level | Tool | Where | Command |
|---|---|---|---|
| Backend unit | Jest 29 + SWC (Medusa's default setup) | `apps/backend/src/**/__tests__/*.unit.spec.ts` | `pnpm --filter @autocommerce/backend test:unit` (prints coverage) |
| Backend module integration | Jest + `@medusajs/test-utils` | `apps/backend/src/modules/*/__tests__/` | `pnpm --filter @autocommerce/backend test:integration:modules` (needs Postgres) |
| Backend HTTP integration | Jest + `@medusajs/test-utils` | `apps/backend/integration-tests/http/*.spec.ts` | `pnpm --filter @autocommerce/backend test:integration:http` (needs Postgres and Redis; prints coverage) |
| Storefront unit | Vitest | `apps/storefront/__tests__/*.test.ts` | `pnpm --filter @autocommerce/storefront test` |
| End-to-end | Playwright 1.63.0 + `@axe-core/playwright` 4.14.1 | `apps/storefront/e2e/` (config `apps/storefront/playwright.config.ts`) | `pnpm --filter @autocommerce/storefront e2e` (needs running backend and storefront, see below) |
| All unit tests | Turborepo | root | `pnpm test` |

State on 2026-11-27 (after PROMPT-003):
- Product tests exist for every custom backend piece and the storefront: backend unit (Stack CI, `pnpm test`), backend HTTP integration on real Postgres and Redis service containers (`backend-integration` job in `e2e.yml`, on every PR that touches `apps/**`), storefront Vitest, and the Playwright E2E suite against real Stripe TEST mode (`e2e` job).
- Stripe is replaced by a local FIXTURE server and locally signed webhooks in the integration tests (labelled as such); real Stripe runs only in the E2E job.
- Module integration tests (`test:integration:modules`): the `product_validation` storage module has specs since 2026-12-11 (PROMPT-006); they run on real Postgres in the `backend-integration` job.
- Mutation and property testing are not adopted yet.

### Coverage measurement (AG7-16)
The backend unit and HTTP integration runs pass `--coverage` (Jest's built-in istanbul; no extra dependency). CI prints the text table and summary in the job log; nothing is uploaded. Coverage covers `apps/backend/src` without tests, migrations and the admin folder, and is written to the git-ignored `apps/backend/coverage/<run>/`. The unit run enforces per-folder thresholds for money and order code (see [Coverage thresholds](#coverage-thresholds-r-032-prompt-004)); the HTTP integration run has none. The storefront is not measured yet.

Measured 2026-11-27 (lines / branches, %). "Before" is `main` a6c46d2; "after" adds the R-032 error and fallback tests (Stripe unreachable or unconfigured, Redis down, malformed provider data, amount, currency and livemode mismatches):

| Folder (`apps/backend/src/…`) | Unit before | Unit after | HTTP integration |
|---|---|---|---|
| `modules/stripe-checkout` | 73.5 / 66.2 | 98.8 / 97.9 | 74.4 / 56.8 |
| `modules/order-access` | 38.1 / 14.8 | 100 / 88.9 | 81.0 / 70.4 |
| `lib/checkout` (cart binding, constants) | 81.0 / 79.4 | 100 / 91.2 | 86.2 / 70.6 |
| `api/store/ac` (helpers) | 83.3 / 93.3 | 92.9 / 95.6 | 87.1 / 80.0 |
| `api/store/ac/checkout/[cart_id]/start` (route) | 0 / 0 | 100 / 97.4 | 94.6 / 83.1 |
| `api/store/ac/orders/[order_ref]/status` (route) | 0 / 0 | 100 / 97.1 | 93.5 / 71.0 |
| `lib/rate-limit` | 73.0 / 69.8 | 94.4 / 84.0 | 65.5 / 58.1 |
| All of `src` | 52.0 / 45.7 | 67.7 / 64.3 | 78.1 / 58.4 |

The unit run now reaches the ≥95 % line target for the money and order code. The routes are unit-tested with fakes for Query, Medusa's workflows and Stripe; the HTTP integration run proves the same paths against Medusa, Postgres, Redis and the Stripe fixture, and is unchanged by R-032 (no integration tests were added). The `api/store/ac` helper gap is the re-export shims left at the old paths by the module refactor (#41). Branch coverage is still below line coverage in the integration run, because its error branches are now proven in the unit run.

### Coverage thresholds (R-032, PROMPT-004)
Measured 2026-11-29 on the AG-004-02 branch (`main` 22d2bca plus the AG-004-02 tests), unit run, 29 suites, 546 tests. Values are per folder including subfolders, lines / branches, %. The threshold is the measured value rounded down to the integer and is set in `apps/backend/jest.config.js` (unit run only); a run below it fails `pnpm check` and CI.

| Folder (`apps/backend/src/…`) | Unit at 7d00fe4 | Unit now | Threshold (lines / branches) |
|---|---|---|---|
| `modules/stripe-checkout` | 98.8 / 97.9 | 98.8 / 99.1 | 98 / 99 |
| `modules/order-access` | 100 / 88.9 | 100 / 96.3 | 100 / 96 |
| `lib/checkout` | 100 / 91.2 | 100 / 100 | 100 / 100 |
| `api/store/ac` (helpers, shims, start and status routes) | 92.9 / 95.6 (helpers) | 100 / 99.5 | 100 / 99 |
| `modules/notifications` (wiring, store, dispatch, detection, email provider, templates) | 57.6 / 31.2 | 99.3 / 95.5 | 99 / 95 |
| `workflows/hooks` (complete-cart binding) | 0 / 0 | 100 / 100 | 100 / 100 |
| `subscribers` | 0 / 0 | 100 / 100 | 100 / 100 |
| `jobs` | 0 / 0 | 100 / 100 | 100 / 100 |

Every critical folder reaches the 95 % line and branch target in the unit run. The HTTP integration run (61 tests, unchanged) still proves the same paths against Medusa, Postgres 16 locally / 17 in CI, Redis and the Stripe fixture; its numbers did not change because AG-004-02 added unit tests only.

What is left uncovered, and why no test was written:
- **Default parameters behind `@InjectManager`** (`notifications/service.ts` five, `order-access/service.ts` one): the decorator always passes a context, so `sharedContext = {}` can never run.
- **Default `env = process.env` / `nowMs = Date.now()` / `alert = alertUnreconciled` arguments** in `stripe-checkout/client.ts`, `guard.ts`, `notifications/providers/email/options.ts` and `detection.ts`: tests pass explicit values on purpose so they do not depend on the machine's environment.
- **Unreachable defensive branches**: `mapStripeEvent`'s final `not_supported` return (the type filter above it already rejects every other event type), the status route's `d.allowed ? 0` inside a list filtered to refused decisions, and `notification.data ?? {}` in the email provider (the dispatcher always passes data).
- **Statement artefacts of SWC's CommonJS export getters** (`export const X = …` or `export class` lines whose value no other module under test reads, e.g. `DETECTION_WINDOW_SECONDS`, `HANDLED_EVENT_TYPES`): the code runs at import; istanbul counts the getter.
- **One sort direction** in the detection fairness comparator (`ca < 0 ? -1 : 1` with a checked session first): the order of comparator calls is up to the engine; both outcomes of the rule are asserted by "never-checked sessions are looked up before due re-checks".

Property tests (AG7-17, `fast-check` 4.10.2): `stripe-checkout/__tests__/money.property.unit.spec.ts` (round trip, one answer for every amount representation including exponent notation and BigNumber-like objects, exact half-up rounding against BigInt arithmetic, symmetry and monotonicity, refusal of malformed, non-finite and out-of-range input), `src/__tests__/cart-binding.property.unit.spec.ts` (binding hash independent of amount representation and line order, changes with any price, quantity or shipping change) and `catalogue-import/__tests__/amount.property.unit.spec.ts` (the validator accepts exactly 0.01 to 100000 with at most 2 decimals; `normAmount` agrees with exact cents, so an unchanged price is never an update).

Raise a threshold when coverage rises. Lowering one needs a reason in this section and CEO acceptance.

**Focused runs (AG8-17).** Thresholds only make sense for the full unit run: `pnpm --filter @autocommerce/backend test:unit` (CI and `pnpm check`). The script always passes `--coverage`, so a focused run such as `pnpm --filter @autocommerce/backend test:unit src/api/__tests__/status-route.unit.spec.ts` measures only the files that one suite imports and fails every folder threshold even when its tests pass. For a focused run add `--coverage=false` (Jest applies the last flag), e.g. `pnpm --filter @autocommerce/backend test:unit src/api/__tests__/status-route.unit.spec.ts --coverage=false`, or run `TEST_TYPE=unit npx jest <path>` from `apps/backend`. Report coverage only from a full run.

**`ajv` override (R-023, AG8-15).** The root `pnpm.overrides` entry `@rushstack/node-core-library>ajv: 8.20.0` is scoped to that one package, but pnpm de-duplicates, so the lockfile now has a single `ajv` 8 version: every ajv 8 consumer (including `ajv-formats` 3.0.1, `ajv-draft-04` and the admin dashboard's form resolvers through their peer dependency) resolves to 8.20.0 instead of 8.13.0. `ajv` 6.15.0 (lint tooling) is outside the advisory range (>= 7, < 8.18) and unchanged. No application code imports `ajv`. A Medusa upgrade that needs another ajv 8 minor must re-check this override.

**Security overrides of 2026-12-11.** `cross-spawn@7` (7.1.1), `dompurify@3` (3.5.0) and `minimatch@11` (11.0.10) are pinned in the root `pnpm.overrides`. Only `dompurify` needs this: `@medusajs/cloud` pins an older version exactly. The parents of the other two accept the fixed versions, but the lockfile held the old ones. All three are exact pins, so later fixes do not arrive by themselves: check them on every Medusa upgrade and security alert, and remove an entry once the lockfile resolves to the fixed version or later without it. `glob` 7.2.3 (jest only) stays open: the fix is version 14, which jest 29 is not built for.

## End-to-end suite (PROMPT-002, T-002-03)
The suite proves the first shopping journey ([contract](../architecture/first-shopping-journey.md)) against a real backend, storefront, Postgres, Redis and Stripe TEST mode.

| File | What it proves |
|---|---|
| `e2e/checkout.stripe.spec.ts` | NL and DE: browse, add, quantity 2, pay with 4242 4242 4242 4242 on checkout.stripe.com, `paid` from the status route (webhook-made order), items, quantity and EUR total equal the backend cart, refresh stays paid, wrong token and another browser see nothing, completed cart 404. Cancel keeps the cart and is never paid. Declined card 4000 0000 0000 0002 never paid. Success URL before payment shows pending. A cart change after checkout start leaves the old Checkout Session unpayable. |
| `e2e/storefront.spec.ts` | Locale switch keeps the product page and the cart (backend region moves), empty cart, backend validation errors, axe scan (WCAG 2.1 A/AA, no serious or critical violations) of chooser, catalogue, product, cart and checkout pages. Runs on desktop and on a mobile viewport (Pixel 7). |
| `e2e/a11y.spec.ts` | axe (WCAG 2.1 A/AA plus landmark rules; fails on serious/critical) in nl and de: chooser, catalogue, product, empty and filled cart, checkout form clean and with validation errors, cancelled, return and order for an unknown ref, newsletter confirm (invalid link), 404. No legal pages exist yet. Paid confirmation is not scanned (needs Stripe). Desktop only. |
| `e2e/perf.spec.ts` | Performance samples for [performance-baseline](../operations/performance-baseline.md). |
| `e2e/support/testids.ts` | The `data-testid` names the storefront provides (one list). |

Every "not paid" assertion reads the backend status route `GET /store/ac/orders/:order_ref/status`, not only the UI. The `@stripe` tests skip themselves unless `E2E_STRIPE=1`; Playwright reports them as skipped. No retries (`retries: 0`): a flaky payment test gets a task.

**In CI:** `.github/workflows/e2e.yml` ([ci-cd](ci-cd.md#e2e-workflow-prompt-002)). **Locally**, without Stripe (the cloud container cannot reach api.stripe.com, D-020): start Postgres and Redis ([local development](local-development.md)), then migrate, seed and start the backend and build and start the storefront, then
```
cd apps/storefront
E2E_PUBLISHABLE_KEY=<seeded pk_ token> pnpm e2e        # @stripe tests skipped
```
With your own Stripe TEST key on a machine that can reach Stripe: run `stripe listen --forward-to localhost:9000/hooks/payment/stripe-checkout_stripe-checkout`, give the printed `whsec_` to the backend as `STRIPE_WEBHOOK_SECRET`, start it with `STRIPE_TEST_SECRET_KEY`, and run with `E2E_STRIPE=1`. Results land in `e2e/results/` and `e2e/report/` (git-ignored); `pnpm e2e:report` opens the HTML report. In Claude Code cloud sessions Playwright's Chromium is pre-installed; elsewhere run `pnpm exec playwright install chromium` once.

## Coverage
| Requirement | Heading |
|---|---|
| Test pyramid / levels | Test levels |
| Risk-based coverage targets | Coverage targets by risk |
| Test rules (determinism, data, fakes, AI) | Rules |
| Commands now | Current commands |
| Stack-specific tooling | Stack test tooling (D-010) |

## Change log
- 2026-12-01 AG-004-02 (review AG8-15, AG8-17): focused unit runs and thresholds; scope of the `ajv` override.
- 2026-11-29 AG-004-02 (R-032, AG7-17): unit coverage thresholds per money and order folder, exclusions with reasons, property tests.
- 2026-11-27 AG-003-04 (R-032): coverage after the error and fallback tests (unit before/after, integration).
- 2026-11-27 AG-003-04 (AG7-16, AG7-18): status authoritative; current test state; coverage measurement and baseline numbers.
- 2026-11-26 T-002-03 (AG-002-03): Playwright E2E suite, how to run it locally and in CI.
- 2026-11-26 T-001-07 (AG-001-07): replaced "Pending stack approval (D-010)" with the stack test tooling and commands.
