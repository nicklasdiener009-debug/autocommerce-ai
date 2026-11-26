# Completion report — AG-001-07
1. Assignment: T-001-07, approved stack foundation (PROMPT-001 §5.1, §8.2, §12; D-010, D-013, D-014). Brief: AG-001-07-brief.md.
2. Work completed: Set up a pnpm 10.28.0 + Turborepo monorepo pinned to Node 26.13.1.
   - apps/backend: Medusa 2.23.0, generated with create-medusa-app@2.23.0, which now produces the dtc-starter layout. I removed the demo seed, search and example routes.
   - apps/storefront: Next.js 16.4.6 default page from create-next-app, plus Vitest.
   - docker-compose.yml with Postgres 17 and Redis 7, bound to 127.0.0.1. Placeholder .env.example files.
   - medusa-config.ts uses the Redis event bus, workflow engine and locking when REDIS_URL is set, and has a MEDUSA_WORKER_MODE switch.
   - One trivial test per app, a new stack-ci.yml, npm in Dependabot, and the stack sections of the four engineering docs plus repository-structure.md.
   - No product features: no store pages, accounts, integrations or payment config.
3. Files created: package.json, pnpm-lock.yaml, pnpm-workspace.yaml, turbo.json, .nvmrc, docker-compose.yml, apps/backend/** (incl. .env.example, src/__tests__/foundation.unit.spec.ts), apps/storefront/** (incl. .env.example, __tests__/foundation.test.ts, vitest.config.ts, AGENTS.md written by Next.js), .github/workflows/stack-ci.yml
4. Files modified: .github/dependabot.yml (npm ecosystem), docs/engineering/{local-development,development-standards,testing-strategy,ci-cd}.md (pending sections replaced; change logs added or extended), docs/architecture/repository-structure.md (section 2 now records the created skeleton; status authoritative). I resolved a merge conflict in the ci-cd.md change log by keeping both lines. I did not touch CLAUDE.md, ci.yml, docs/org, scripts or .gitignore.
5. Important decisions:
   - Prettier config lives in root package.json (no .prettierrc/.prettierignore, which were not on the allowed list). It covers apps code and root json/yml only.
   - pnpm settings live in pnpm-workspace.yaml because .npmrc is git-ignored. onlyBuiltDependencies is limited to @medusajs/telemetry, @swc/core, esbuild and sharp. msgpackr-extract and protobufjs are skipped (optional).
   - turbo.json counts as workspace config.
   - The stack job runs on ubuntu-latest, not ubuntu-slim: it builds both apps, which is heavier than lint/docs. It has path filters, cancel-in-progress and no matrix.
   - Next.js is 16.4.6 (latest create-next-app), not dtc-starter's 16.3.8. The storefront is a plain default page because guest checkout only (D-016) means no account features. MEDUSA_LICENSE_KEY is not set anywhere (D-017).
6. Tests performed (exact commands; Node 26.13.1, pnpm 10.28.0):
   pnpm check (= format:check, lint, typecheck, test, build), in the working copy and again in a fresh clone (/tmp/fresh) following local-development.md step by step: npm install -g pnpm@10.28.0; pnpm install --frozen-lockfile; pnpm services:up; cp .env.example + openssl secrets; pnpm --filter @autocommerce/backend db:migrate; pnpm check; pnpm dev; curl /health, /app, /store/products, :8000; medusa user -e ... (local throwaway)
   MEDUSA_WORKER_MODE=server npx medusa develop + MEDUSA_WORKER_MODE=worker PORT=9001 DISABLE_MEDUSA_ADMIN=true npx medusa develop
   python3 scripts/check_docs.py; python3 -m unittest discover -s scripts/tests
   docker run rhysd/actionlint:1.7.7; docker run zricethezav/gitleaks:v8.18.4@sha256:75bd... detect --redact
7. Test results:
   - Fresh clone: pnpm check exit 0; Prettier "All matched files use Prettier code style!"; Jest 1/1 passed; Vitest 1/1 passed; both builds succeeded.
   - Running apps: /health "OK", admin 200, /store/products 400 without a publishable key (expected), storefront 200. The backend log shows Redis connections for the event bus, workflow engine (incl. PubSub) and locking. Server and worker modes ran side by side with health OK and 0 errors in their logs.
   - check_docs exit 0; 58 unittest OK; actionlint exit 0; gitleaks "19 commits scanned … no leaks found". git status is clean in the fresh clone after the full run.
8. Known defects: stack-ci.yml has not run on GitHub yet; its first run will happen on the integration PR. Install time there is a GUESS (2–4 min per run).
9. Remaining work:
   - CEO-owned: CLAUDE.md still says "stack not approved" and "no apps/". Its Testing commands should add `pnpm check`.
   - Add `stack` to the required-check target when protection exists. Note that its path filter would leave doc-only PRs pending.
   - Integration tests and E2E come with the first module or flow.
10. Risks: Next.js 16 rewrites AGENTS.md on `next dev` (it is committed, so the tree stays clean). Medusa ≥2.19 bundles proprietary EE packages gated by a licence key (D-017; never set the key). The CI minute budget is unmeasured until the first GitHub run.
11. Dependencies: Built on origin/claude/project-thread-lpughg at 91401f5, with 581c33c (verification spike, D-016/D-017) merged in.
12. Confidence and limitations: High for local behaviour (everything above was actually run). Tests ran on x86_64 only; Arm runtime is untested (spike V-4 BLOCKED). To run anything, the Docker daemon had to be started manually in this container and Node 26 installed into /opt/node26. Token/cost usage: n/a.
13. Recommended next steps: open the integration PR to get the first stack-ci run and measure minutes; update CLAUDE.md for the approved stack; the next prompt can start product modules on this skeleton.
14. Git: branch task/T-001-07-stack-foundation, head 1c5f62a (feature commit 8c2ca87 + merge of claude/project-thread-lpughg 581c33c). Pushed, no PR.

V-items touched: V-1 confirmed (Medusa 2.23.0 on Node 26.13.1, Postgres 17, Redis modules); V-2 partially confirmed (server and worker modes start against Redis; no long-run test); V-7 consistent (the template requires AUTH_MFA_ENCRYPTION_KEY).
