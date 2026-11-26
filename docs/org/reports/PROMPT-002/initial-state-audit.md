# PROMPT-002 initial state audit

Status: authoritative
Owner: CEO

Audit by the PROMPT-002 CEO, 2026-11-26 12:44 to 13:10 UTC, in the cloud container (x86_64, 4 CPU, 15 GB RAM). Every line below was checked by the CEO in this session unless it says otherwise.

## 1. Starting commit and repository state
- Default branch `main`. Latest commit on `main`: `c1b4360` "Merge PR #10: B-003 done; publish final reports automatically".
- PROMPT-001 merges on `main`: PR #1 `50e1fd1` (foundation), PR #6 `41322dd`, Dependabot PRs #2 to #4, PR #7 `5b3169d` (SHA-pinned actions), PR #8 `88afa44`, PR #9 `128afcf`, PR #10 `c1b4360`.
- Open pull requests: none (GitHub API, 13:05 UTC).
- Remote branches: `main`, `claude/project-thread-nashm5` (this prompt), `dependabot/github_actions/pnpm/action-setup-6` (stale Dependabot branch, no open PR), `task/T-001-03-stack-architecture`, `task/T-001-07-stack-foundation`, `task/T-001-08-verification-spike` (merged PROMPT-001 history, kept).
- PROMPT-002 branch starts from `c1b4360`.

## 2. Application structure
- Monorepo: pnpm 10.28.0 workspaces + Turborepo 2; `apps/backend` (Medusa), `apps/storefront` (Next.js); root `docker-compose.yml` (Postgres 17-alpine, Redis 7-alpine, bound to 127.0.0.1).
- `apps/backend`: `medusa-config.ts` with Redis event bus, workflow engine and locking when `REDIS_URL` is set; worker mode env-driven; admin can be disabled. `src/` has README placeholders only (api, jobs, links, modules, subscribers, workflows, admin). One unit test (`foundation.unit.spec.ts`), jest configured for unit and integration types.
- `apps/storefront`: Next.js 16.4.6 App Router default page (`app/page.tsx`), one vitest test.
- Existing functionality: none customer-facing. No products, regions, carts, payments or store pages.

## 3. Dependencies and versions (from manifests and lockfile)
| Item | Version |
|---|---|
| Node (required, `.nvmrc`) | 26.13.1 |
| pnpm | 10.28.0 |
| Medusa packages | 2.23.0 (`@medusajs/medusa`, framework, cli, test-utils, dashboard, admin-sdk) |
| Next.js / React | 16.4.6 / 19.3.0 |
| TypeScript | backend ^6.0.3, storefront ^5 |
| zod | 4.6.7 |
| Stripe SDK | `stripe` 23.2.0, pulled in by `@medusajs/payment-stripe` 2.23.0 (bundled with Medusa) |

Medusa capability findings (read in `node_modules`):
- `@medusajs/payment-stripe` 2.23.0 implements PaymentIntents only; no Stripe Checkout Session support. A small custom payment provider is needed for Stripe-hosted Checkout (contract section 6).
- `@medusajs/translation` 2.23.0 (MIT) ships with Medusa, behind feature flag `translation`: native product content translation.
- `GET /store/orders/:id` has no authentication middleware in 2.23.0 (`dist/api/store/orders/middlewares.js`): guest order access must not rely on it.
- `POST /hooks/payment/:provider` answers 200 and queues the event; signature checks happen later in the provider. The contract adds a synchronous signature pre-check.
- Enterprise packages (`@medusajs/rbac`, `auth-oidc`, `audit`) are present in `node_modules` as in PROMPT-001; no licence key set (D-017).

## 4. Tests and CI
- `pnpm check` on Node 26.13.1 here: exit 0 in 17 s (format, lint, typecheck, 2 unit tests, both builds), 12:47 UTC.
- `python3 scripts/check_docs.py`: exit 0. `scripts/tests`: unit tests for the docs checker and checklist progress.
- Workflows: `ci.yml` (docs, gitleaks), `stack-ci.yml` (format, lint, typecheck, test, build; path-filtered). No integration or E2E tests exist.

## 5. Environment, tools and permissions
| Item | Result | Source |
|---|---|---|
| Node in cloud | 22.23.5 by default; Node 26.13.1 installed from nodejs.org into /opt/node26 (works) | CEO |
| Docker | CLI 29.9.3 present; Docker Hub pulls failed with 429 at 12:37 UTC | PROMPT-000 thread, not re-run by the CEO |
| PostgreSQL / Redis | apt PostgreSQL 16.15 and Redis 7.0.15 preinstalled and started | CEO |
| Claude Code CLI | 2.1.332 installed; authenticated through the session (headless runs used in PROMPT-001) | CEO (version), PROMPT-001 (auth) |
| Stripe API from cloud | `api.stripe.com` denied by the network policy (proxy 403) | CEO, 12:50 UTC |
| Stripe test key | Owner reports adding Actions secret `STRIPE_TEST_SECRET_KEY` (12:54 UTC). The Actions secrets API is blocked from this session (proxy 403), so the CEO cannot list it; first E2E run will confirm | Owner-reported |
| GitHub contents, PRs, merges | Available (MCP and git push to `claude/*`) | CEO |
| GitHub settings / Actions secrets API | Blocked from the cloud session (proxy 403) | CEO |
| Auto-delete head branches ON, Dependabot alerts ON, Dependabot security updates ON | Seen in the owner's Chrome at 12:36 UTC by the PROMPT-000 thread | Claude-observed in owner's browser, not by this CEO |
| Branch protection | Unavailable on GitHub Free private repo (R-006, D-011) | PROMPT-001, unchanged |

## 6. PROMPT-001 outstanding issues
- **R-081 (services not reproduced by the CEO): now reproduced.** Postgres 16.15 + Redis 7.0.15, `pnpm db:migrate` succeeded in 10 s, `medusa develop` answered `/health` 200 after 9 s, Redis modules connected. Difference: apt Postgres 16, not the compose Postgres 17 image (Docker Hub rate-limited). `pnpm start` from `apps/backend` fails with "Could not find index.html in the admin build directory": `medusa start` must run from the build output (`.medusa/server`). Recorded for the Dockerfiles and the staging design (T-002-04).
- **R-014 (Arm untested): open**, assigned to T-002-04 on the owner's Apple Silicon Mac (D-022).
- **R-006 (no branch protection): unchanged**, process rule in force.
- **B-002 / D-018:** old project-folder org copy deleted at 12:49 UTC; PROMPT-000 page source saved first as `docs/org/checklist/prompt-000.html`. `/mnt/project-files/autocommerce/reports/` kept.

## 7. Differences from the PROMPT-001 report
- PROMPT-001 recorded `main` at PR #9; PR #10 (`c1b4360`) merged since, adding the final-report publishing procedure.
- PROMPT-001 noted the cloud has Node 22 only; Node 26 can be installed from nodejs.org.
- `pnpm start` behaviour above was not noted in PROMPT-001.
- No other difference found.

## 8. Risks and blockers at start
- Real Stripe test-mode runs are possible only in GitHub Actions (D-020); local runs use signed fixtures, labelled as such.
- Free Actions minutes (R-011): the E2E workflow adds Postgres/Redis services and a browser; keep it path-filtered.
- Tax, shipping, legal texts are test configuration only (D-021); real sales blocked.
- Translations are written by Claude, need a native-speaker review before real sales.

## Change log
- 2026-11-26 PROMPT-002 CEO: created.
