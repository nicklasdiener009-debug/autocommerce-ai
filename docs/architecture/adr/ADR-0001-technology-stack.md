# ADR-0001: Technology stack

Status: authoritative
Owner: CTO / Architect (AG-001-03)
Decision: approved by the owner on 2026-11-26 00:35 UTC (approvals card "Approve free Medusa stack"). Questions 1, 2, 4 and 5 decided on owner delegation the same day (see the stack evaluation §11).
Date: 2026-11-26 · Decider: owner (PROMPT-001 §19 gate 1)

## Context

AutoCommerce AI needs one shared commerce backend serving many specialised storefronts. On top of it come AI-driven research, content, marketing and advertising, plus supplier and order workflows. One founder builds it through Claude Code agents. The owner's standing rule (2026-11-26) is **only free options**: defaults must have zero recurring cost. Full evaluation: [technology-stack-evaluation.md](../technology-stack-evaluation.md).

## Decision (approved 2026-11-26)

- TypeScript on Node.js 26 LTS, pnpm + Turborepo monorepo.
- Medusa v2 backend (API server + worker); one multi-tenant Next.js storefront app.
- PostgreSQL and Redis self-hosted in Docker; Cloudflare R2 for media and backups.
- Anthropic Claude via the official TypeScript SDK behind an internal `ai` module (budget $0 until the owner sets one).
- Stripe for payments; Sentry Developer and PostHog free tiers; Jest/Vitest/Playwright; GitHub Actions within the free quota.
- Hosting: none until the first live store, then an Oracle Cloud Always Free VM with Docker Compose behind Cloudflare Free.

## Consequences

- Positive: commerce basics come from Medusa; one language for agents; $0 recurring infrastructure; portable components (Postgres, S3 API, Docker, OpenTelemetry).
- Negative: coupling to Medusa's upgrade cadence; self-managed operations on a single free VM with no SLA; Oracle may reclaim idle instances; runtime AI, domains and payment fees cannot be free.
- Follow-up: verification spike (items V-1 to V-10 in the evaluation) before the stack foundation is built.

## Alternatives considered

Custom NestJS core; Shopify multi-store; Python/Saleor; Render, Vercel, Railway, Neon, Medusa Cloud or AWS hosting (paid; kept as later scaling options); LangChain or Vercel AI SDK; Kafka; Pinecone. Reasons are in §4 and §8 of the evaluation.
