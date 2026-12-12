# PROMPT-007 review-fix round: common rules (AG-007-13..15)
- Repo nicklasdiener009-debug/autocommerce-ai. Base: branch `claude/prompt-007-wave-3` @ `6c5f1da` (PR 102). Your branch: `task/<ID>-<slug>`. Push it; never push main; no force push.
- Findings: /mnt/project-files/reviews/AG-007-11/security-review.md and code-review.md (read only your own sections; grep, don't read whole files).
- Contract: docs/architecture/product-lifecycle.md section 7.2 (lead-owned; don't edit, send wording to the lead).
- Lead-owned, do not edit: apps/backend/src/api/middlewares.ts, medusa-config.ts, docs/, .github/, root config. Send needed entries to the lead.
- Touch only your listed files plus new tests next to them. Other workers in parallel: AG-007-12 (S-01/S-04 admin route guards in lib/store-pricing + middlewares), AG-007-13 (prices route, publish.ts), AG-007-14 (catalogue import), AG-007-15 (store-launch module, switch route, monitoring).
- Run `pnpm format:check` (prettier) before pushing; CI fails on it.
- Token rules: run only targeted tests while working (single spec files); run typecheck, lint, unit and the HTTP specs you touched once at the end; CI repeats the rest. Don't merge main.
- Cloud test setup: Postgres 16 at /usr/lib/postgresql/16/bin (initdb as user postgres, trust auth, role autocommerce / password local-dev-only), `redis-server --daemonize yes`, env DB_HOST=localhost DB_USERNAME=autocommerce DB_PASSWORD=local-dev-only REDIS_URL=redis://localhost:6379 MEDUSA_DISABLE_TELEMETRY=true. Node 22 works locally (CI uses 26).
- Report to the lead thread (terse): branch + head SHA, one line of gate results, contract wording needed, open questions.
