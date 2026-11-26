# Development standards

Status: proposed
Owner: CTO role (stack-neutral rules by AG-001-02)

Stack-neutral rules that apply to every change, followed by the tooling for the approved stack (D-010).

## Principles
1. Smallest sufficient change; no speculative features or abstractions.
2. Readable over clever. Names say what things are; comments say why.
3. Explicit interfaces: shared interfaces and schemas are written down in the [contracts register](../org/registers/contracts.md) before parallel work starts.
4. Fail loudly and safely: validate input at boundaries, handle errors explicitly, never swallow exceptions silently.
5. Everything is reproducible: one documented command to set up, run, test.

## Code structure
- One responsibility per module; boundaries follow the approved architecture (see [docs/architecture/](../architecture/system-overview.md)). Do not invent structure outside it.
- Shared backend logic lives once; storefront-specific behaviour is configuration or a thin adapter, not a copy.
- External services (suppliers, payments, ad platforms, AI models) sit behind an interface so they can be replaced and faked in tests.
- No dead code, commented-out code or TODOs without a task ID.

## Naming and style
- Files and directories: lowercase, hyphen or underscore consistently per language convention. Docs: lowercase-hyphen `.md`.
- `.editorconfig` governs whitespace (UTF-8, LF, final newline). Formatter and linter are mandatory once the stack is chosen; formatting changes are never mixed with logic changes.
- Python repo tooling: 3.11+, standard library only, type hints on public functions, no third-party installs.

## Errors, logging, configuration
- Configuration via environment variables or config files; defaults safe; secrets only from the environment/secret store, referenced by name (`.env.example` lists names, never values).
- Structured logs; never log secrets, tokens, full card data, or personal data (see [security baseline](../security/security-baseline.md)).
- Money: integer minor units plus currency code; never floating point. Timestamps: UTC, ISO 8601.
- Idempotency for operations with external side effects (orders, refunds, emails, ad changes).

## Dependencies
- Add a dependency only with a stated reason, licence check, maintenance check and pinned version. Prefer the standard library. Dependabot covers GitHub Actions now; language ecosystems are added after stack approval ([ci-cd](ci-cd.md)).
- Paid services and new SaaS require owner approval.

## Documentation
- Every module/service has a short README: purpose, interface, how to run and test.
- Decisions go to the [decisions register](../org/registers/decisions.md); architecture decisions as ADRs under `docs/architecture/`.
- Governing docs carry `Status:` and `Owner:` lines under the H1; links are relative and checked by `scripts/check_docs.py`.

## Review checklist
Acceptance criteria met · tests added or reason stated ([testing](testing-strategy.md)) · no secrets · error paths handled · no unrelated changes · docs updated · security impact considered · rollback understood.

## Stack tooling (D-010)
Applies to the approved stack ([ADR-0001](../architecture/adr/ADR-0001-technology-stack.md)).
- **Runtime and package manager.** Node.js 26.13.1 (`.nvmrc`; `engines` `>=26.13.0 <27`) and pnpm 10.28.0 (`packageManager`). The workspace is defined in `pnpm-workspace.yaml` (`apps/*`).
- **Lockfile policy.** `pnpm-lock.yaml` is committed and CI installs with `--frozen-lockfile`. Any dependency change commits the updated lockfile in the same PR. Never edit it by hand.
- **Install scripts.** Only packages listed in `onlyBuiltDependencies` may run install scripts. Adding one needs a reason in the PR.
- **Formatter.** Prettier, configured in the root `package.json` (`"prettier"`: no semicolons, ES5 trailing commas). It formats app code, root JSON and root YAML only; Markdown and docs keep their own style, and git-ignored output is skipped automatically. Commands: `pnpm format` / `pnpm format:check`.
- **Linter.** ESLint 9 flat config per app: `apps/backend/eslint.config.ts` uses `@medusajs/eslint-plugin` recommended rules, and `apps/storefront/eslint.config.mjs` uses `eslint-config-next`. Command: `pnpm lint`.
- **Type checker.** `tsc --noEmit` per app (`pnpm typecheck`). The backend uses TypeScript 6 and must list ambient types explicitly (`"types": ["node", "jest"]`). The storefront runs `next typegen` first.
- **Task runner.** Turborepo (`turbo.json`) runs `build`, `lint`, `typecheck`, `test` and `dev` across apps and caches results locally.
- **Framework conventions.** The backend follows Medusa's project layout (`src/modules`, `workflows`, `subscribers`, `jobs`, `api`, `links`, `admin`; see [repository structure](../architecture/repository-structure.md)). Modules own their tables and talk through services and events ([ADR-0002](../architecture/adr/ADR-0002-architecture-style.md)). Database changes go through Medusa migrations (`medusa db:generate <module>` then `pnpm --filter @autocommerce/backend db:migrate`). The storefront uses the Next.js App Router.
- **Dependency scanning.** Dependabot (npm + GitHub Actions, weekly; Medusa and Next.js updates grouped). Licence checking is not automated yet. New dependencies need a licence note in the PR (MIT/Apache-2.0/BSD/ISC preferred).
- **Pre-commit hooks.** None, to keep setup simple; run `pnpm check` before pushing. CI enforces the same checks.

## Coverage
| Requirement | Heading |
|---|---|
| Stack-neutral coding rules | Principles; Code structure; Naming and style |
| Error handling, logging, config | Errors, logging, configuration |
| Dependency policy | Dependencies |
| Documentation standard | Documentation |
| Review standard | Review checklist |
| Language-specific tooling | Stack tooling (D-010) |

## Change log
- 2026-11-26 T-001-07 (AG-001-07): replaced "Pending stack approval (D-010)" with the stack tooling for the approved stack.
- 2026-11-26 CEO (PROMPT-001 close): intro updated; tooling section is no longer pending.
