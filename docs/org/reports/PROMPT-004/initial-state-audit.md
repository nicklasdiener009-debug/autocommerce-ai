# PROMPT-004 starting-state audit (Phase 0)

Status: authoritative (CEO-verified 2026-11-27 20:27-21:10 UTC)
Owner: CEO

## Repository
- `main` = `7d00fe4` (merge of PR #43). No open PRs. CI run 46063296316 on `7d00fe4`: success. Stack CI run 46063125875 on `85847cd` (#42): success. An E2E run on `85847cd` was still in progress at audit time.
- PROMPT-003 work present on main: catalogue import module (`src/modules/catalogue-import`, 3,555 lines incl. tests), admin routes `/admin/ac/catalogue-import[/runs[/:id]]`, CLI `catalogue:import`, module seams from #41 (`src/lib/checkout`, `src/lib/log`, `stripe-checkout/public.ts`), IPv6 /64 rate-limit keys from #42.
- Environment: Claude Code CLI 2.1.332 present at `/opt/claude-code` (PROMPT-003 memory: logged in). Local runs used Node 26.13.1, pnpm 10.28.0, apt PostgreSQL **16** and Redis (Docker Hub not used); CI uses Postgres 17.

## Coverage baseline (CEO-run, `main` 7d00fe4), lines / branches %
| Folder (`apps/backend/src/…`) | Unit | HTTP integration |
|---|---|---|
| `modules/stripe-checkout` | 98.75 / 97.86 | 74.38 / 56.83 |
| `modules/order-access` | 100 / 88.88 | 80.95 / 70.37 |
| `lib/checkout` | 100 / 91.17 | 86.2 / 70.58 |
| `api/store/ac` (helpers) | 92.94 / 95.55 | 87.14 / 80.0 |
| `api/store/ac/checkout/[cart_id]/start` | 100 / 97.4 | see run |
| `api/store/ac/orders/[order_ref]/status` | 100 / 97.1 | see run |
| `modules/notifications` | 57.6 / 31.2 | 77.66 / 56.02 |
| `workflows/hooks` (complete-cart-binding) | 0 / 0 | 90.62 / 42.85 |
| `subscribers` | 0 / 0 | 86.66 / 50.0 |
| `jobs` | not in unit table | 76.92 / 0 |
| `lib/rate-limit` | 94.35 / 84.0 | 62.05 / 53.0 |
| All of `src` | 67.71 / 64.27 | 77.56 / 58.01 |

Unit: 19 suites, 385 tests passed. HTTP integration: 4 suites, 61 tests passed. Gaps for R-032: notifications (unit branches 31 %), the cart-binding workflow hook and subscribers (no unit tests, low integration branches), jobs (0 % branches).

## Carried-in risks (priority for PROMPT-004)
| Risk | State at start | PROMPT-004 handling |
|---|---|---|
| R-032 coverage | Money code ≥95 % unit lines; notifications, hook, subscribers, jobs below | AG-004-02 (Q rows) |
| AG7-13..15 module seams | Fixed in #41 | Verify only; supplier code gets its own boundaries (contract section 2) |
| AG7-17 property tests | None | `fast-check` 4.10.2 added; AG-004-02 for existing money code, AG-004-04/05 for supplier code |
| R-023 `ajv` | Open, moderate, tooling path | AG-004-02 investigates |
| R-025 E2E failure | Open, not recurred in PROMPT-003 | AG-004-02 checks run history |
| R-028 IPv6 keys | Mitigated in #42 (unit tests) | CEO re-verifies tests exist; close |
| R-014 Ampere, R-027 B2 | Blocked on owner (no server, D-024) | Stay BLOCKED, not a prerequisite |
| R-026 email retention | Awaiting owner | Re-ask in the approvals thread |
| R-030 remote images | Open | Stays open; image ingestion is a documented future requirement (contract section 10) |
| R-031 detection flood | Open, low | Documentation only |
