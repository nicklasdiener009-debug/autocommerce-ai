# autocommerce-ai

Planned multi-storefront commerce platform with one shared backend and AI-driven product research, content, marketing and fulfilment.

**Status (2026-12-19): pre-launch. Medusa v2 backend and Next.js storefront in `apps/` with checkout, order operations, finance ledger, support and admin control centre, all in TEST mode (no live Stripe, no real orders or customer mail). Many reviewed branches are still being merged; see the [handover](docs/org/handover-next-lead.md). Setup: [docs/engineering/local-development.md](docs/engineering/local-development.md).**

## Quick start
```
nvm use && corepack enable && pnpm install   # Node and pnpm versions are pinned (.nvmrc, packageManager)
docker compose up -d                          # local Postgres and Redis
pnpm check                                    # typecheck, lint, tests
python3 scripts/org/cloud_setup.py            # cloud containers only
```
Details and env variables: [local development](docs/engineering/local-development.md), [env reference](docs/operations/env-reference.md).

## Start here
- [CLAUDE.md](CLAUDE.md) — instructions for Claude Code and other AI agents
- [docs/org/](docs/org/) — how the AI organisation works (constitution, procedures, registers)
- [docs/architecture/](docs/architecture/) — stack evaluation, blueprint, system overview
- [docs/engineering/](docs/engineering/git-workflow.md) — git workflow, contribution guide, standards, testing, CI/CD, local development
- [docs/operations/](docs/operations/README.md) — operations index: go-live, staging, runbooks, owner to-do
- [docs/org/capsules/](docs/org/capsules/README.md) — short per-module briefs, read before opening source
- [docs/org/CONTEXT-PACK.md](docs/org/CONTEXT-PACK.md) — context pack for workers
- [docs/org/handover-next-lead.md](docs/org/handover-next-lead.md) — handover for the next lead
- [docs/security/security-baseline.md](docs/security/security-baseline.md) — security baseline

## Check the repository
```
python3 scripts/check_docs.py
bash scripts/org/docs_check.sh   # links, capsule size, index coverage
python3 -m unittest discover -s scripts/tests -v
```
Requires Python 3.11+ (stdlib only). See [local development](docs/engineering/local-development.md).
