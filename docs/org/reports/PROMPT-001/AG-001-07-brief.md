# Agent brief — AG-001-07 (CTO thread: approved stack foundation)
Prompt: PROMPT-001 · Task: T-001-07 · Permission: C1 on the listed paths; push only this task branch
Covers PROMPT-001 §5.1 (final structure), §8.2 (CI after approval), §12 (dev environment). Decisions: D-010, D-013, D-014.

1. Branch task/T-001-07-stack-foundation from origin/claude/project-thread-lpughg (not from task/T-001-03).
2. The V-1..V-11 verification spike runs in a separate thread (T-001-08, file docs/architecture/verification-spike.md, which you must not edit). If your skeleton work confirms or refutes a V-item, say so in your report.
3. Minimal monorepo skeleton per docs/architecture/repository-structure.md: root package.json + workspace config + lockfile, pinned Node version file, Medusa v2 backend app and Next.js storefront app as minimal generated boilerplate that builds and starts, docker-compose.yml for local Postgres and Redis, .env.example with placeholders only, lint/format/typecheck/test commands with one trivial passing test per app. NO product features: no research/scoring, no storefront pages beyond the default, no integrations, no payment config.
4. Stack CI as a NEW file .github/workflows/stack-ci.yml: permissions contents: read; actions/checkout@v5 with persist-credentials: false; actions/setup-node pinned major; timeouts; dependency cache; install, lint, typecheck, test, build. Fit the free minutes. Do not edit ci.yml.
5. Fill the stack sections of docs/engineering/local-development.md (fresh clone to running apps, every command tested by you) and the "Pending stack approval (D-010)" sections in development-standards.md, testing-strategy.md and ci-cd.md. Keep each doc's change log.

May change ONLY: package.json, lockfile, workspace config, Node version file, apps/**, packages/** (only if the structure doc needs it now), docker-compose.yml, .env.example, .github/workflows/stack-ci.yml, .github/dependabot.yml (add npm ecosystem), docs/architecture/repository-structure.md, and the four docs/engineering files above. NOT CLAUDE.md, ci.yml, docs/org, scripts.

Before pushing: `python3 scripts/check_docs.py` and `python3 -m unittest discover -s scripts/tests` pass; no secrets; `.gitignore` covers node_modules/.next/build output (tell me if not; .gitignore is CEO-owned). Push the branch, open no PR, message the CEO thread with the 14-item report (docs/org/templates/completion-report.md). Free options only: no sign-ups, no paid services, no real credentials.
