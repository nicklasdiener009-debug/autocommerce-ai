# Testing strategy

Status: proposed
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
Both run in CI ([ci-cd](ci-cd.md)) once CI has run. Local setup: [local-development](local-development.md).

## Pending stack approval (D-010)
Test frameworks, runner commands, coverage tool, mutation/property tools, browser/e2e tool, test containers and the per-module commands will be added after the owner approves the stack. Options: [technology-stack-evaluation.md](../architecture/technology-stack-evaluation.md).

## Coverage
| Requirement | Heading |
|---|---|
| Test pyramid / levels | Test levels |
| Risk-based coverage targets | Coverage targets by risk |
| Test rules (determinism, data, fakes, AI) | Rules |
| Commands now | Current commands |
| Stack-specific tooling | Pending stack approval (D-010) |
