# autocommerce-ai

Planned multi-storefront commerce platform with one shared backend and AI-driven product research, content, marketing and fulfilment.

**Status: foundation phase (PROMPT-001). Stack approved (D-010): Medusa v2 + Next.js monorepo skeleton in `apps/`; no product features yet. Setup: [docs/engineering/local-development.md](docs/engineering/local-development.md).**

## Start here
- [CLAUDE.md](CLAUDE.md) — instructions for Claude Code and other AI agents
- [docs/org/](docs/org/) — how the AI organisation works (constitution, procedures, registers)
- [docs/architecture/](docs/architecture/) — stack evaluation, blueprint, system overview
- [docs/engineering/](docs/engineering/git-workflow.md) — git workflow, contribution guide, standards, testing, CI/CD, local development
- [docs/security/security-baseline.md](docs/security/security-baseline.md) — security baseline

## Check the repository
```
python3 scripts/check_docs.py
python3 -m unittest discover -s scripts/tests -v
```
Requires Python 3.11+ (stdlib only). See [local development](docs/engineering/local-development.md).
