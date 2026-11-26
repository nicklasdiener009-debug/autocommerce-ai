# Development standards

Status: proposed
Owner: CTO role (stack-neutral rules by AG-001-02)

Stack-neutral rules that apply to every change. Language- and framework-specific tooling is pending the stack decision.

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

## Pending stack approval (D-010)
Filled in after the owner approves the stack. Options under evaluation are in [technology-stack-evaluation.md](../architecture/technology-stack-evaluation.md). To be defined per chosen stack:
- Language/runtime version and package manager; lockfile policy
- Formatter, linter, type checker with exact commands and config files
- Framework conventions (project layout, routing, data access, migrations)
- Dependency scanning and licence checking tools
- Pre-commit hooks (if any)

Until then no language tooling is configured and none should be added.

## Coverage
| Requirement | Heading |
|---|---|
| Stack-neutral coding rules | Principles; Code structure; Naming and style |
| Error handling, logging, config | Errors, logging, configuration |
| Dependency policy | Dependencies |
| Documentation standard | Documentation |
| Review standard | Review checklist |
| Language-specific tooling | Pending stack approval (D-010) |
