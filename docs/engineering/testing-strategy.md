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
- Module integration tests (`test:integration:modules`) have no specs yet.
- Mutation and property testing are not adopted yet.

### Coverage measurement (AG7-16)
The backend unit and HTTP integration runs pass `--coverage` (Jest's built-in istanbul; no extra dependency). CI prints the text table and summary in the job log; nothing is uploaded. Coverage covers `apps/backend/src` without tests, migrations and the admin folder, and is written to the git-ignored `apps/backend/coverage/<run>/`. There are **no failing thresholds yet**: the numbers below are the baseline, and thresholds per risk class (table above) come in a later prompt. The storefront is not measured yet.

Measured 2026-11-27 on `main` 0164f97 plus this change (lines / branches, %):

| Folder (`apps/backend/src/…`) | Unit run | HTTP integration run |
|---|---|---|
| `modules/stripe-checkout` | 74.8 / 68.1 | 74.5 / 57.3 |
| `modules/order-access` | 38.1 / 14.8 | 81.0 / 70.4 |
| `api/store/ac` (helpers) | 85.8 / 87.3 | 86.7 / 75.9 |
| `api/store/ac/checkout/[cart_id]/start` (route) | 0 / 0 | 94.6 / 83.1 |
| `api/store/ac/orders/[order_ref]/status` (route) | 0 / 0 | 93.5 / 71.0 |
| `modules/notifications` | 57.0 / 32.7 | 79.3 / 57.3 |
| All of `src` | 51.8 / 45.7 | 78.2 / 58.5 |

The runs are complementary (routes are only exercised over HTTP), and neither yet reaches the ≥95 % line target for money and order code. The gaps are mostly error and fallback branches (Stripe unreachable, Redis down, malformed provider data).

## End-to-end suite (PROMPT-002, T-002-03)
The suite proves the first shopping journey ([contract](../architecture/first-shopping-journey.md)) against a real backend, storefront, Postgres, Redis and Stripe TEST mode.

| File | What it proves |
|---|---|
| `e2e/checkout.stripe.spec.ts` | NL and DE: browse, add, quantity 2, pay with 4242 4242 4242 4242 on checkout.stripe.com, `paid` from the status route (webhook-made order), items, quantity and EUR total equal the backend cart, refresh stays paid, wrong token and another browser see nothing, completed cart 404. Cancel keeps the cart and is never paid. Declined card 4000 0000 0000 0002 never paid. Success URL before payment shows pending. A cart change after checkout start leaves the old Checkout Session unpayable. |
| `e2e/storefront.spec.ts` | Locale switch keeps the product page and the cart (backend region moves), empty cart, backend validation errors, axe scan (WCAG 2.1 A/AA, no serious or critical violations) of chooser, catalogue, product, cart and checkout pages. Runs on desktop and on a mobile viewport (Pixel 7). |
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
- 2026-11-27 AG-003-04 (AG7-16, AG7-18): status authoritative; current test state; coverage measurement and baseline numbers.
- 2026-11-26 T-002-03 (AG-002-03): Playwright E2E suite, how to run it locally and in CI.
- 2026-11-26 T-001-07 (AG-001-07): replaced "Pending stack approval (D-010)" with the stack test tooling and commands.
