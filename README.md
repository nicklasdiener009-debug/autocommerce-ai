# autocommerce-ai

Multi-storefront commerce platform: one shared Medusa v2 backend, a Next.js storefront, and AI agents that research products, write content, run marketing and handle fulfilment under human approval gates.

**Status: pre-launch.** The stack is approved (D-010, D-013) and the shopping, order-operations, support, finance and measurement features are built in waves. Nothing is live: budget is EUR 0, no live Stripe, real orders, ads or customer messages without the owner's approval (see [CLAUDE.md](CLAUDE.md)).

## Start here
- [CLAUDE.md](CLAUDE.md): rules for Claude Code and every other agent (stack, security, git workflow, merge gates D-019)
- [AGENTS.md](AGENTS.md): short rules for Codex and other coding agents, message format and token rules
- [docs/org/](docs/org/): how the AI organisation works (constitution, procedures, registers, decisions)
- [docs/architecture/](docs/architecture/): stack, blueprint, system overview, `commerce-operations.md` contract
- [docs/engineering/](docs/engineering/local-development.md): git workflow, standards, testing, CI/CD, local development
- [docs/operations/](docs/operations/): runbooks, observability, backup and restore, staging
- [docs/security/security-baseline.md](docs/security/security-baseline.md): security baseline

## Layout
| Path | Content |
|---|---|
| `apps/backend/` | Medusa v2 backend: modules, admin API under `/admin/ac`, store API under `/store/ac`, control-centre admin screens |
| `apps/storefront/` | Next.js storefront (nl and de) |
| `scripts/` | Repo tooling in Python 3.11+ stdlib only, tests in `scripts/tests/` |
| `docs/` | All documentation; `docs/org/capsules/` holds one short module note per area where merged |

## Run it locally
Details and troubleshooting: [local development](docs/engineering/local-development.md).
```
python3 scripts/org/cloud_setup.py   # cloud container: installs dependencies, writes /tmp/ac-env.sh
pnpm install
pnpm services:up                     # Postgres 17 and Redis 7 via docker compose
pnpm dev                             # backend and storefront through Turborepo
```
Cloud sessions without Docker can use a local Postgres and Redis; the integration tests then need `DB_HOST=localhost`.

## Test
```
python3 scripts/check_docs.py                    # docs, links, required sections
python3 -m unittest discover -s scripts/tests    # repo tooling and hygiene checks
pnpm check                                       # format, lint, typecheck, unit tests, build
pnpm --filter @autocommerce/backend test:integration:http   # needs Postgres and Redis
```
Run noisy gates through `scripts/org/quiet.sh <command>`: it prints counts and failures and keeps the full log in `/tmp/ac-quiet/`. Never claim green without the CI run on the exact head.

## Working with the agent team
- Work happens on `task/<ID>-<slug>` branches; only a PR merges to `main`, with green CI, review and the owner's standing permission (D-019).
- Agents report one line per event (`DONE id=... sha=... gates=...`), details in a report file. The shared event ledger and the agent briefs live in the project files, not in this repository. Format: [AGENTS.md](AGENTS.md).
- Decisions are in [docs/org/registers/decisions.md](docs/org/registers/decisions.md); the token and compute policy is [docs/org/07-token-efficiency-policy.md](docs/org/07-token-efficiency-policy.md).
