# Agent brief — AG-001-03 (CTO / Architect: technology stack evaluation + architecture blueprint)
Prompt: PROMPT-001 · Task: T-001-03 · Model: opus · Effort: high · Permission level: R0 research + C1 on docs/architecture only

## Task
Deliver PROMPT-001 §7 (technology stack evaluation, owner approval gate) and §11 (initial architecture blueprint) plus §10 system overview and the §5.1 repository-structure proposal. Research with current primary sources (official docs, pricing pages) and cite them inline with access date. Propose ONE coherent stack; do NOT treat it as approved. Owner decides.

## Product requirements (from PROMPT-001 §7.1)
Multiple specialised storefronts; one shared backend; central product/catalogue management; automated product research and evaluation; AI-assisted product selection; automated content generation; organic marketing workflows; paid advertising integrations; campaign measurement/optimisation; order and fulfilment workflows; supplier and marketplace integrations; customer and order management; analytics/reporting; automated testing and monitoring; growing scale. New storefronts/integrations must not duplicate the backend. Owner is a single founder running the project through AI agents (Claude Code) — developer productivity for AI agents, low ops burden and low starting cost matter a lot. Anthropic Claude models are the AI provider available today.

## Deliverables (repo paths, branch task/T-001-03-stack-architecture)
1. docs/architecture/technology-stack-evaluation.md — every item of §7.4: executive summary, requirements, criteria (§7.3, 15 criteria, weighted, weights explained), alternatives and comparison tables for all 20 decision areas of §7.2, one recommended stack and how the parts fit together, cost ranges (only where a cited source supports it; label estimates GUESS), risks/trade-offs, rejected alternatives and why, migration/scaling, questions for the owner. Front block `Status: awaiting owner approval`.
2. docs/architecture/initial-system-blueprint.md — §11: all 15 components, data ownership, API boundaries, service responsibilities, event flows, shared vs storefront data, tenant/storefront isolation, failure handling, scaling, security boundaries; modular monolith vs SOA vs other with reasoning; Mermaid diagrams. `Status: proposed`.
3. docs/architecture/system-overview.md — §10: confirmed requirements / proposed architecture / awaiting approval / future / out of scope, clearly separated.
4. docs/architecture/repository-structure.md — §5.1: structure now (stack-independent, see contract) and the PROPOSED structure after stack approval (e.g. apps/, services/ or modules, packages/, infrastructure/, …) with purpose of each directory, justified for the recommended stack. No empty folders created.
5. docs/architecture/adr/ADR-0001-technology-stack.md and ADR-0002-architecture-style.md — status Proposed, short (context, decision proposed, consequences, alternatives).
6. A 1-page owner decision summary at docs/architecture/stack-decision-summary.md: the recommendation in plain language, 2–3 real alternatives with one-line trade-offs, monthly cost range for the start phase, what approval unlocks, open questions (max 5).

## Acceptance criteria
1. All 20 areas of §7.2 have ≥2 realistic alternatives compared against the criteria; trade-offs, not only advantages.
2. Important external claims (pricing, plan limits, capabilities) cite a primary source URL with access date.
3. One coherent stack; integration explained; nothing presented as approved or implemented.
4. Blueprint covers all 15 components and all 9 "Address" topics of §11.
5. Relative links valid; Status/Owner front block on every doc (see contract).

## Context
- /mnt/project-files/autocommerce/org/reports/PROMPT-001/CONTRACT-repo-layout.md (repo layout + front block rule)
- /mnt/project-files/autocommerce/org/02-constitution.md, 05-model-routing.md (read-only)
- The full PROMPT-001 text: thread message cmsg_01GasNrCX24jtmKHuZNigkKMBypCqxCUWDga2P9QBiSaXh

## Allowed changes
Only docs/architecture/**. Never write to /mnt/project-files except your completion report to /mnt/project-files/autocommerce/org/reports/PROMPT-001/AG-001-03-report.md.

## Restrictions
No product code, no stack commitment, no paid sign-ups, no secrets, never push to main. If run as a thread: push only your task branch and do NOT open a PR to main; the CEO thread integrates it.

## Report
13-section completion report (docs/org/templates/completion-report.md format).
