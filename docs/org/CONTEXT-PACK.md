# Context pack for worker threads

Status: authoritative (CEO, 2026-12-11)
Owner: CEO

Read this instead of exploring the repository. It covers what a worker needs for a backend or docs package; your brief adds the goal, allowed files and contract sections. Rules live in [CLAUDE.md](../../CLAUDE.md) and the [efficiency rules](07-token-efficiency-policy.md#standing-efficiency-rules-2026-12-11); this page only points and summarises.

## Architecture in one screen
- pnpm 10.28 + Turborepo monorepo, Node from `.nvmrc`. `apps/backend` is Medusa v2 (modular monolith), `apps/storefront` is Next.js. Postgres 16 and Redis.
- Our code in `apps/backend/src/`: `modules/<name>` (data + service, own migrations), `lib/<area>` (pure logic, most unit tests), `workflows/<area>` (Medusa workflow engine steps), `api/admin/ac/...` and `api/store/ac/...` (routes), `subscribers/`, `jobs/`.
- New modules are registered in `apps/backend/medusa-config.ts` and new route groups get a rate limiter in `apps/backend/src/api/middlewares.ts`. Both files are lead-owned at integration: put your entries in ONE final "wiring" commit.
- Contracts: PROMPT-004..008 in [product-lifecycle.md](../architecture/product-lifecycle.md); PROMPT-009..015 in [commerce-operations.md](../architecture/commerce-operations.md). Read only the sections your brief names. Section 12 of the latter binds every later package.

## Conventions that bite
- **Module isolation.** Module services run in isolated containers. Governance (`governance`), exceptions (`ops_exception`) and payment reads are resolved in routes, workflow steps, subscribers or jobs (`resolveGovernance` in `src/lib/ops`), never inside another module's service.
- **Governance.** Deny by default. Every governed call sends `data_observed_at` and a lower-case `market`; keys are per attempt. `AC_ENVIRONMENT` unknown means `misconfigured` (deny all).
- **Store scope.** `store_id` = `store_profile.id`; body or query for admin routes, header `x-ac-store-id` for support. Unknown store answers 404 `store_not_found`.
- **Money.** Integer minor units and `src/lib/ops/money.ts` (Stripe code uses `src/modules/stripe-checkout/money.ts`); never floats.
- **Module keys.** Never `pricing` (Medusa's own); renaming a key also renames the migrations `.snapshot-<key>.json`.
- **Events.** `AcEvent` envelope, checked by `assertEventSafe` (no personal data).
- **Stripe.** TEST keys only (`sk_test_`); browser Stripe journeys need the CI secret and cannot run in cloud threads.

## Environment and gates
- One-time per container: `python3 scripts/org/cloud_setup.py` then `source /tmp/ac-env.sh` (Node checksum-verified from nodejs.org, pnpm, Postgres 16, Redis, `pnpm install` with a shared store).
- Run package scripts, not bare `jest` (they set `--experimental-vm-modules`): in `apps/backend`, `pnpm test:unit`, `pnpm test:integration:modules -- <path>`, `pnpm test:integration:http -- <path>`. HTTP tests use a fixed port: one run at a time per container.
- While developing run only the tests you touch; run the full unit suite and your module and HTTP specs once before reporting. CI repeats everything.
- Coverage thresholds: `src/subscribers` and `src/api/store/ac/` need 100 % lines, so every new store route or subscriber needs a unit test with fakes.
- `medusaIntegrationTestRunner` restores the database before each test: seed inside each test.
- Local `tsc` shows a few errors in `integration-tests/` from stale generated `.medusa` types; CI typecheck is the judge.
- Docs: `python3 scripts/check_docs.py`; scripts: `python3 -m unittest discover -s scripts/tests`.

## Git and CI gotchas
- Push only `task/<ID>-<slug>` (workers) or `claude/*` (lead). Merge `origin/main` in, never rebase or force-push.
- The CI `secrets` job (gitleaks) scans every fetched branch, so a false positive on any worker branch fails every PR. Avoid key-shaped test strings; if one is unavoidable, tell the lead (fix is a `.gitleaksignore` fingerprint).
- Knex raw SQL expands arrays with `in (?)`, not `any(?)`.
- `query.graph` from `sales_channel` to products returns empty; query `product_sales_channel`.
- Spreading a Medusa service (`{...svc}`) loses its methods; use `Object.create(svc)`.

## Agent coordination (ledger, capsules, A2A)
- **A2A format.** Agent-to-agent messages are one `key=value` line (DONE, REV, FAIL, Q, ASSIGN, DEC); human-facing posts stay plain. Spec: `briefs-0915/COMMON-A2A.md` in the shared project folder.
- **Ledger.** Append your DONE/REV/FAIL with `bash /mnt/project-files/state/ledger.sh append EV ID k=v ...`; read only `tail N` or `grep ID`, never the whole `ledger.jsonl`. The mount is noexec, so always call it through `bash`. Repo equivalent: `scripts/org/ledger.py` (B132-07).
- **Capsules.** Read `docs/org/capsules/<module>.md` (max 60 lines: entry points, invariants, test commands, gotchas, last-verified sha) before opening module source; update it and bump the sha when you change the module. Index: `docs/org/capsules/README.md` (B132-07).
- Cite code as `path:line@sha`, never paste it.

## Reporting
Report once: branch, head SHA, base, gates with counts, what was simulated, interpretations, and open points. Mark nothing verified yourself; the lead and an independent reviewer do. Template: [completion-report.md](templates/completion-report.md).

## Change log
- 2026-12-13 B136-09: added ledger, capsules and A2A section.
- 2026-12-11 CEO (PROMPT-009..015): created on the owner's efficiency instruction.
