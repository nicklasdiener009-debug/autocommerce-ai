# ADR-0002: Architecture style

Status: authoritative
Owner: CTO / Architect (AG-001-03)
Decision: approved by the owner on 2026-11-26 00:35 UTC (approvals card "Approve free Medusa stack"). Questions 1, 2, 4 and 5 decided on owner delegation the same day (see the stack evaluation §11).
Date: 2026-11-26 · Decider: owner (PROMPT-001 §19 gate 2)

## Context

PROMPT-001 §11 asks whether a modular monolith, a service-oriented architecture or another approach is the best starting point, without premature microservices. Constraints: one founder, AI-agent development, a free single VM at launch, and transactional consistency for orders and payments. Detail: [initial-system-blueprint.md](../initial-system-blueprint.md).

## Decision (approved 2026-11-26)

Start as a **modular monolith**: one backend codebase and one PostgreSQL database, run as two processes (API server and worker), plus a separate storefront app. Domain modules own their tables and talk to each other only through service interfaces and events. A module is extracted into its own service only when it meets an extraction criterion: independent scaling, a different runtime, a different availability need, or a blocking deploy cadence.

## Consequences

- Positive: one deployable, simple local setup, ACID transactions for checkout, fewer CI minutes, fits the free VM, easy for agents to test end to end.
- Negative: one bad deploy affects everything (mitigated by tests and staged rollout); module discipline must be enforced in review.
- Follow-up: boundary rules go into `CLAUDE.md` and the development standards once the stack is approved.

## Alternatives considered

Coarse service-oriented split (premature, more ops); microservices (unsuitable for a single founder); serverless functions (poor fit for long workflows, vendor-specific).
