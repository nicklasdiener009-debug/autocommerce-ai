# Repository structure

Status: authoritative
Owner: CTO / Architect (AG-001-03)
Topic: repository-structure
Prompt: PROMPT-001 §5.1 · Task: T-001-03 · Date: 2026-11-26

Two parts: the **structure now**, which is stack-independent and created in PROMPT-001, and the **proposed structure after stack approval**. **No empty product directories are created** before the owner approves the stack (shared contract for PROMPT-001).

## 1. Structure now (stack-independent)

```text
autocommerce-ai/
├── README.md               project entry point
├── CLAUDE.md               instructions for Claude Code sessions
├── SECURITY.md             how to report a vulnerability
├── .claude/settings.json   Claude Code permission deny rules (push to main, force push, .env/key reads)
├── .editorconfig  .gitignore  .gitattributes
├── .github/                PR and issue templates, CODEOWNERS, dependabot.yml, workflows/
├── docs/
│   ├── org/                PROMPT-000 organisation (constitution, roles, lifecycle, routing,
│   │                       procedures, registers, templates) + reports/PROMPT-NNN/
│   ├── architecture/       this folder: stack evaluation, blueprint, overview, ADRs
│   ├── engineering/        git workflow, contribution guide, standards, testing, CI/CD, local dev
│   └── security/           security baseline
└── scripts/                repo tooling, Python 3 stdlib only (docs check, checklist tools), tests/
```

| Directory | Purpose |
|---|---|
| `docs/org/` | The governing organisation framework, versioned with the code it governs |
| `docs/architecture/` | Why the system is shaped as it is; ADRs record each material decision |
| `docs/engineering/` | How work is done day to day (branches, reviews, tests, CI) |
| `docs/security/` | Security rules every agent must follow |
| `scripts/` | Small, dependency-free tooling that CI runs (`python3 scripts/check_docs.py`) |
| `.github/` | Review process and CI configuration |
| `.claude/` | Shared Claude Code permission rules for every agent session |

## 2. Stack structure (created 2026-11-26, T-001-07)

The owner approved the stack (D-010). These files exist now, as a skeleton without product features:

```text
autocommerce-ai/
├── package.json  pnpm-workspace.yaml  pnpm-lock.yaml  turbo.json  .nvmrc
├── docker-compose.yml                local Postgres 17 + Redis 7 (127.0.0.1 only)
├── apps/
│   ├── backend/                      Medusa 2.23.0 (create-medusa-app; demo seed and example routes removed)
│   │   ├── medusa-config.ts          Redis modules when REDIS_URL is set; MEDUSA_WORKER_MODE
│   │   ├── .env.example              placeholders only
│   │   └── src/                      Medusa layout with README stubs + one foundation unit test
│   └── storefront/                   Next.js 16.4.6 (create-next-app default page) + Vitest
└── .github/workflows/stack-ci.yml
```

`packages/`, `infrastructure/` and `tests/e2e/` from the target structure below are **not created yet**. Each appears with its first real content: shared code, the VM bootstrap at Phase 1, and the first end-to-end flow respectively.

## 3. Target structure

Target layout for the approved stack (TypeScript monorepo: Medusa v2 backend, Next.js storefront, pnpm + Turborepo). Directories appear only when the first real code for them is written.

```text
autocommerce-ai/
├── package.json  pnpm-workspace.yaml  pnpm-lock.yaml  turbo.json  .nvmrc
├── .env.example                      placeholders only, never real values
├── apps/
│   ├── backend/                      Medusa app: API server + worker (same code, two modes)
│   │   └── src/
│   │       ├── modules/              our domain modules: storefront, research, ai, content,
│   │       │                         marketing, advertising, supplier, analytics, ops
│   │       ├── workflows/            multi-step operations with retries and compensation
│   │       ├── subscribers/          event handlers (thin; start workflows)
│   │       ├── jobs/                 scheduled jobs
│   │       ├── api/                  custom REST routes (store/, admin/, webhooks/)
│   │       ├── links/                module links between our modules and Medusa core
│   │       └── admin/                Admin UI extensions (approval queues, ops panel)
│   └── storefront/                   Next.js multi-tenant storefront (all stores)
├── packages/
│   ├── config/                       shared ESLint, TypeScript and Prettier config
│   ├── storefront-config/            schema + validation for per-store configuration
│   └── integration-kit/              shared adapter helpers: retries, rate limits, signature checks
├── infrastructure/
│   ├── docker/                       docker-compose.yml (VM) + dev override, reverse-proxy config
│   └── vm/                           idempotent bootstrap script, backup and restore scripts
├── tests/
│   └── e2e/                          Playwright suites across storefront + backend (per-store smoke tests)
├── docs/                             as above, plus operations/ (runbooks: deploy, backup, restore, incident)
└── scripts/                          as above
```

| Directory | Purpose and justification |
|---|---|
| `apps/backend/` | One deployable backend (modular monolith, [ADR-0002](adr/ADR-0002-architecture-style.md)). Medusa's own project layout (`modules`, `workflows`, `subscribers`, `jobs`, `api`, `links`, `admin`) is kept so agents can rely on framework documentation (layout per Medusa docs; training knowledge, verify in spike V-1) |
| `apps/backend/src/modules/` | Each domain module owns its tables and service interface. This is the seam for a later service extraction |
| `apps/storefront/` | One app for all stores (stack evaluation area 3). A second storefront app only if a store genuinely diverges |
| `packages/` | Code shared by both apps. Created only when something is actually shared; no speculative packages |
| `infrastructure/` | Everything needed to rebuild the free VM from scratch, reviewed like code (area 18) |
| `tests/e2e/` | Cross-app tests that don't belong to one app; unit and integration tests live next to the code |
| `docs/operations/` | Runbooks for the self-managed VM (needed because the free-only rule replaces managed hosting with our own operations) |

### Differences from the PROMPT-001 §5.1 example

| Example directory | Proposal | Reason |
|---|---|---|
| `services/` | **Not created** | No separately deployed services in a modular monolith; domain logic lives in `apps/backend/src/modules/` |
| `integrations/` | **Folded into backend modules** and `packages/integration-kit/` | Integrations need commerce data and workflows in the same process; a top-level folder would invite cross-boundary imports |
| `apps/`, `packages/`, `infrastructure/`, `tests/`, `scripts/` | Kept | As described above |
| `docs/operations/` | Added at Phase 1 | Runbooks for the self-hosted VM |

### Rules

- Apps may import from `packages/`; packages never import from apps.
- A module never imports another module's internals or tables; it uses the service interface or events.
- Every new top-level directory needs a line in this document.

## Change log
- 2026-11-26 T-001-03: structure now + proposed structure.
- 2026-11-26 T-001-07: section 2 records the created stack skeleton; status authoritative after D-010.
- 2026-11-26 CEO (PROMPT-001 close): SECURITY.md and .claude/ added to section 1 so every tracked top-level path is documented.
