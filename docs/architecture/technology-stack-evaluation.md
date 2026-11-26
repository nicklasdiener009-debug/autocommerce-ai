# Technology stack evaluation

Status: authoritative
Owner: CTO / Architect (AG-001-03)
Decision: approved by the owner on 2026-11-26 00:35 UTC (approvals card "Approve free Medusa stack"). Questions 1, 2, 4 and 5 decided on owner delegation the same day (see §11).
Topic: technology-stack
Prompt: PROMPT-001 §7 · Task: T-001-03 · Date: 2026-11-26

> **The recommended stack was approved by the owner on 2026-11-26 (PROMPT-001 §19 gates 1 and 2). Nothing is implemented yet.** The owner's delegated decisions on the open questions are in [§11](#11-questions-for-the-owner). Items V-1 to V-10 are verified in a spike before the stack foundation is built.

## Contents

1. [Executive summary](#1-executive-summary)
2. [Product requirements](#2-product-requirements)
3. [Evaluation criteria and weights](#3-evaluation-criteria-and-weights)
4. [Alternatives and comparison tables](#4-alternatives-and-comparison-tables)
5. [Recommended stack and how it fits together](#5-recommended-stack-and-how-it-fits-together)
6. [Cost under the free-only rule](#6-cost-under-the-free-only-rule)
7. [Risks and trade-offs](#7-risks-and-trade-offs)
8. [Rejected alternatives](#8-rejected-alternatives)
9. [Migration and future scaling](#9-migration-and-future-scaling)
10. [Items to verify after approval](#10-items-to-verify-after-approval)
11. [Questions for the owner](#11-questions-for-the-owner)
12. [Sources](#12-sources)

## 1. Executive summary

**Recommended stack: one TypeScript monorepo, built only from free and open-source software and free tiers, as the owner requires ("only free options", standing owner rule, 2026-11-26).** It consists of:

- a **Medusa v2** commerce backend, run as a modular monolith (API server plus background worker),
- one multi-tenant **Next.js** storefront app serving every niche store,
- **PostgreSQL** and **Redis** self-hosted in Docker,
- **Cloudflare** free tier for DNS, CDN and R2 media storage,
- **Stripe** for payments (no monthly fee),
- the **Anthropic Claude API** behind an internal AI module,
- **GitHub Actions** for CI.

Until the first store goes live, nothing is hosted at all. Development runs locally, in Claude Code cloud sessions and in CI. The first live store runs on **one Oracle Cloud Always Free VM** with Docker Compose.

Why this stack:

- **Fastest path to a real shared commerce backend.** Medusa already provides products, pricing, inventory, sales channels, carts, orders, payments, fulfilment, customers and an admin UI. Our effort goes into what differentiates AutoCommerce (research, AI selection, content, marketing, advertising) instead of rebuilding checkout.
- **Many storefronts without duplicated backends.** Each niche store is a sales channel plus a configuration record served by the same storefront app.
- **Built for AI-agent development.** One language, strong types, conventional structure, fast local tests and one command set make Claude Code agents productive and their output reviewable.
- **$0 recurring infrastructure cost** in both the development phase and the first-store phase (see [§6](#6-cost-under-the-free-only-rule)). Each component's free-tier limit and the point where it would force a paid service are listed there.
- **Clear exits.** Standard Postgres, S3-compatible storage, OpenTelemetry, REST and Docker keep every component portable to paid managed services when revenue justifies it.

What the free-only rule costs us, and the owner should know:

1. **Operations instead of money.** On a self-managed VM, patching, TLS, backups and restore drills are our job. Paid managed hosting (Render, Medusa Cloud) scores higher on reliability and ops in §4 and is documented as the upgrade path.
2. **Oracle free-tier risks.** Oracle may reclaim idle Always Free instances, and creating one can fail for lack of capacity ([S21]). These are mitigations to plan for, not blockers.
3. **Three things cannot be free:** runtime **Claude API** calls (no free tier, [S1]), a **domain name** per store (GUESS ~$10–15/year), and **payment processing fees**, which are a share of revenue, not a fixed cost ([S14]). The AI module ships with a $0 budget (AI features off) until the owner sets one.

The scores in §4 are the CTO's structured judgements, not measurements. Prices and plan limits are cited to primary sources accessed on 2026-11-26. Statements marked *training knowledge* were not re-fetched today and are listed for verification in [§10](#10-items-to-verify-after-approval).

## 2. Product requirements

From PROMPT-001 §7.1 and the owner's brief to this task:

| # | Requirement | Stack implication |
|---|---|---|
| R1 | Multiple specialised storefronts | Storefront creation must be configuration, not code duplication |
| R2 | One shared backend | Single source of truth for catalogue, orders, customers |
| R3 | Central product and catalogue management | Commerce data model with per-storefront availability and pricing |
| R4 | Automated product research and evaluation | Durable long-running jobs, flexible data (JSONB), external API calls |
| R5 | AI-assisted product selection | AI calls with structured output, audit trail, human approval step |
| R6 | Automated content generation | Batch AI, media storage, review workflow |
| R7 | Organic marketing workflows | Scheduled jobs, content publishing integrations |
| R8 | Paid advertising integrations | Provider adapters, spend guardrails, credential isolation |
| R9 | Campaign measurement and optimisation | Metrics ingestion, rollups, attribution |
| R10 | Order and fulfilment workflows | Transactional order model, compensation on failure |
| R11 | Supplier and marketplace integrations | Adapter pattern, webhooks, retries, rate limits |
| R12 | Customer and order management | Auth, customer accounts, admin UI |
| R13 | Analytics and reporting | Event capture plus business KPI queries |
| R14 | Automated testing and monitoring | Test tooling, error tracking, tracing, alerts |
| R15 | Increasing scale over time | Horizontal scaling path without rewrite |
| C1 | Single founder operating through AI agents | Developer productivity for agents and low ops burden weigh most |
| C2 | **Only free options** (owner rule, 2026-11-26) | Hard gate: default choices must have $0 recurring cost; paid options appear only as later scaling paths |
| C3 | Anthropic Claude is the available AI provider | First-class Claude support; provider-agnostic seams where cheap |

## 3. Evaluation criteria and weights

Each option is scored 1 (poor) to 5 (excellent) per criterion. For *Operational complexity*, *Hosting cost*, *Development cost* and *Vendor lock-in*, **higher means better** (simpler, cheaper, less locked in). Weighted score = Σ(score × weight) / 5, range 20–100.

| Abbr. | Criterion | Weight | Why this weight |
|---|---|---|---|
| DevP | Developer productivity (incl. AI agents) | 12 | C1: almost all code is written by Claude Code agents; productivity compounds |
| Ops | Operational complexity | 10 | C1: no ops team; every extra moving part costs owner attention |
| Sec | Security | 9 | Payments, customer PII, ad-spend and supplier credentials |
| Mnt | Maintainability | 9 | Agents must safely change code written months earlier by other agents |
| Eco | Integration ecosystem | 8 | R7–R11 depend on many third-party integrations |
| HCost | Hosting costs | 8 | C2 is applied as a separate hard gate (below), so the weight only ranks options within the gate |
| DCost | Development costs | 8 | Build-vs-buy of commerce basics; tokens and time |
| Rel | Reliability | 7 | Orders and payments must not be lost |
| AI | AI compatibility | 7 | R4–R6 and C3 |
| Sca | Scalability | 5 | R15 matters, but premature scale engineering is the bigger risk now |
| Flex | Long-term flexibility | 5 | Business model may evolve |
| Test | Ease of testing and automation | 4 | Agent output is trusted only through tests |
| Perf | Performance | 3 | Commodity performance is sufficient at the start; storefront speed handled by caching |
| Lock | Vendor lock-in | 3 | Partly covered by Flex; weighted low to avoid double counting |
| Supp | Availability of specialist support | 2 | Agents reduce dependence on hiring, but it still matters for escalations |
|  | **Total** | **100** | |

## 4. Alternatives and comparison tables

**Free-only gate.** Each option is marked ✅ (usable at $0 recurring cost, possibly with limits shown in its name) or 💰 (needs a paid plan). Under the owner's rule only ✅ options can be the default. A 💰 option can still score higher on merit. Where it does, the text says so, and the option is recorded as a later scaling path. Unmarked options are open source or have a free tier; their limits are discussed only where they matter.

The recommended option is in **bold** and listed first in each table. Columns: Sca Rel Sec DevP Mnt Eco AI Perf Ops HCost DCost Flex Lock Supp Test (see §3).

### 1. Backend language and framework

| Option | Sca | Rel | Sec | DevP | Mnt | Eco | AI | Perf | Ops | HCost | DCost | Flex | Lock | Supp | Test | **Weighted** |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| **Medusa v2 (TypeScript, Node.js) as commerce core + custom modules** | 4 | 4 | 4 | 5 | 4 | 4 | 4 | 4 | 4 | 4 | 5 | 4 | 4 | 3 | 4 | **84** |
| Custom NestJS modular monolith (TypeScript) | 4 | 4 | 4 | 3 | 4 | 4 | 4 | 4 | 4 | 4 | 2 | 5 | 5 | 4 | 4 | **76** |
| Shopify (hosted) multi-store + custom TypeScript app backend 💰 | 5 | 5 | 5 | 4 | 3 | 5 | 3 | 5 | 5 | 2 | 4 | 2 | 1 | 5 | 2 | **77** |
| Python (Django/FastAPI) + Saleor | 4 | 4 | 4 | 3 | 4 | 4 | 5 | 3 | 3 | 4 | 3 | 4 | 4 | 4 | 4 | **75** |

**Recommendation: Medusa v2 on Node.js/TypeScript, used as a modular monolith.** Medusa ships the commerce primitives AutoCommerce needs on day one (products, variants, pricing, inventory, sales channels, carts, orders, payments, fulfilment, customers, admin dashboard) and lets us add our own modules (research, AI, content, marketing, advertising, suppliers, analytics) inside the same process. Its core is MIT-licensed, with separately licensed enterprise material ([S4]). The project is active: v2.18 shipped on 23 July 2026 ([S3]), and the repository has about 36.5k stars ([S4]). TypeScript end to end means one language for backend, storefront, tests and tooling. That is the biggest productivity gain for Claude Code agents, which work best in one typed codebase with fast feedback.

*Trade-offs.* We take on framework coupling. Medusa's module, workflow and upgrade conventions shape our code, and a minor-version upgrade can need migration work. Specialist Medusa developers are rarer than generic Node developers (Supp 3). A custom NestJS core avoids the coupling but costs months of rebuilding commerce basics that are not our differentiator (DCost 2). Shopify scores highest on reliability and ops, but every niche store is a paid store, the shared backend becomes a sync problem across stores, and lock-in is the highest (Lock 1). Python/Saleor has the best AI/data ecosystem, but it splits the codebase into Python plus a TypeScript frontend, and Saleor's GraphQL-only API adds weight.

### 2. Frontend framework

| Option | Sca | Rel | Sec | DevP | Mnt | Eco | AI | Perf | Ops | HCost | DCost | Flex | Lock | Supp | Test | **Weighted** |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| **Next.js (React, App Router)** | 4 | 4 | 4 | 5 | 4 | 5 | 5 | 4 | 4 | 4 | 5 | 4 | 4 | 5 | 4 | **87** |
| React Router v7 (formerly Remix) | 4 | 4 | 4 | 4 | 4 | 4 | 4 | 4 | 4 | 4 | 4 | 4 | 5 | 3 | 4 | **80** |
| Astro with React islands | 4 | 4 | 4 | 3 | 4 | 3 | 3 | 5 | 4 | 5 | 3 | 3 | 5 | 3 | 3 | **74** |

**Recommendation: Next.js.** It has the largest React ecosystem, first-class support on every host we compare, and server rendering and caching suited to SEO-critical product pages. Medusa maintains a Next.js starter storefront (training knowledge, to be re-verified in the spike, see V-3). Coding agents have seen more Next.js than any alternative, which lowers revision rates.

*Trade-offs.* Next.js releases often and its caching model has changed between majors, so we pin versions and upgrade deliberately. Some features run best on Vercel. On another host we must check ISR/caching behaviour (V-5). React Router v7 is simpler and less host-dependent but has a smaller ecosystem. Astro gives the fastest content pages but is weaker for cart and checkout interactivity.

### 3. Storefront architecture

| Option | Sca | Rel | Sec | DevP | Mnt | Eco | AI | Perf | Ops | HCost | DCost | Flex | Lock | Supp | Test | **Weighted** |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| **One multi-tenant storefront app; per-storefront config and theme, mapped to a sales channel** | 4 | 4 | 4 | 5 | 5 | 4 | 4 | 4 | 5 | 5 | 5 | 4 | 4 | 3 | 4 | **89** |
| Separate app per storefront, generated from a shared template | 4 | 4 | 4 | 3 | 2 | 4 | 4 | 4 | 2 | 3 | 2 | 5 | 4 | 3 | 3 | **65** |
| Hosted platform store (e.g. Shopify) per niche 💰 | 5 | 5 | 5 | 4 | 3 | 5 | 3 | 5 | 5 | 2 | 4 | 2 | 1 | 5 | 2 | **77** |

**Recommendation: one multi-tenant storefront application.** Each storefront is a configuration record (domain, sales channel, publishable API key, theme tokens, content, navigation, legal pages) rather than a copy of code. A new niche store becomes a data change plus DNS, not a new deployment. Store-specific needs go into theme/config slots first and only become a separate app when a store genuinely diverges.

*Trade-offs.* A bug in the shared app affects every store at once, which we mitigate with E2E tests per storefront config and staged rollout. Strongly different designs per store are harder. Per-app copies give maximum freedom but multiply maintenance by the number of stores, which is exactly what the owner wants to avoid. Hosted stores per niche repeat the lock-in and sync problems from area 1.

### 4. Database

| Option | Sca | Rel | Sec | DevP | Mnt | Eco | AI | Perf | Ops | HCost | DCost | Flex | Lock | Supp | Test | **Weighted** |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| **PostgreSQL (open source) self-hosted in Docker: locally now, on the free VM at launch** ✅ | 3 | 3 | 4 | 5 | 4 | 5 | 4 | 4 | 3 | 5 | 5 | 5 | 5 | 5 | 4 | **85** |
| Render Postgres, paid (free tier expires after 30 days) 💰 | 4 | 4 | 4 | 5 | 4 | 5 | 4 | 4 | 5 | 3 | 5 | 4 | 4 | 5 | 4 | **86** |
| Neon Free (serverless Postgres, branching; 1 GB, 100 CU-hours per project) ✅ staging only | 3 | 3 | 4 | 5 | 4 | 5 | 4 | 4 | 4 | 4 | 5 | 4 | 4 | 4 | 5 | **84** |
| Supabase Free (Postgres + auth + storage; pauses after 1 week idle) ✅ limited | 4 | 4 | 4 | 4 | 4 | 5 | 4 | 4 | 4 | 4 | 4 | 3 | 3 | 4 | 4 | **80** |
| MongoDB Atlas | 4 | 4 | 4 | 3 | 3 | 4 | 4 | 4 | 4 | 3 | 2 | 3 | 3 | 4 | 3 | **69** |

**Recommendation: PostgreSQL**, which Medusa requires. It runs **self-hosted in Docker**: in Docker Compose locally and in Claude Code sessions now, and on the free VM (area 17) at launch. Cost is $0 because PostgreSQL is open source. Postgres also covers full-text search (Medusa lists a PostgreSQL search module, [S23]), JSONB for flexible research data and later pgvector, so no extra data store is needed. Backups are a nightly `pg_dump` to Cloudflare R2's free tier.

*Free-tier limits and the paid trigger.* The VM's 200 GB block storage ([S21]) is far beyond the catalogue's needs (GUESS). The real trigger for paying is **operational**, not size: once order volume makes self-managed backups and restores a business risk, move to managed Postgres (Render Postgres from $6/month, [S10]; or Neon Launch, [S7]). Both are standard Postgres, so the move is a dump/restore.

*Trade-offs.* We are our own DBA: patching, backups and restore drills are on us. Paid managed Postgres scores higher on reliability and ops but breaks the free-only rule. Render's free Postgres is not an option because it expires 30 days after creation and has no backups ([S20]). Neon Free (1 GB and 100 CU-hours per project, [S7]) suits an optional shared staging database and per-PR branches. It is too small for production, where an always-running worker would use about 730 compute hours a month at even the smallest size (GUESS). Supabase Free pauses projects after a week of inactivity ([S11]). MongoDB is unsupported by Medusa.

### 5. Cache and fast-access data

| Option | Sca | Rel | Sec | DevP | Mnt | Eco | AI | Perf | Ops | HCost | DCost | Flex | Lock | Supp | Test | **Weighted** |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| **Redis (open source) self-hosted in Docker next to Postgres** ✅ | 3 | 3 | 4 | 5 | 4 | 5 | 4 | 5 | 4 | 5 | 5 | 5 | 5 | 5 | 4 | **87** |
| Render Key Value, paid 💰 | 4 | 4 | 4 | 5 | 4 | 5 | 4 | 5 | 5 | 3 | 5 | 4 | 4 | 5 | 4 | **87** |
| Upstash Free (500K commands/month) ✅ limited | 4 | 4 | 4 | 5 | 4 | 4 | 4 | 4 | 4 | 4 | 5 | 4 | 4 | 3 | 4 | **84** |
| No Redis (Postgres + in-process memory only) | 2 | 3 | 4 | 4 | 5 | 3 | 3 | 3 | 5 | 5 | 4 | 3 | 5 | 4 | 4 | **78** |

**Recommendation: Redis (open source), self-hosted in Docker next to Postgres.** Medusa's docs label the Redis event, workflow-engine and caching modules "For Production" and the local/in-memory ones "For Development" ([S23]). The in-memory workflow engine is "not recommended to be used in production" ([S24]). So Redis is a framework requirement in production. Locally we may use the in-memory modules for speed, but the VM runs Redis. Redis is never a source of truth.

*Free-tier limits and the paid trigger.* $0 on the VM. Upstash Free (500K commands/month, 250 MB, [S12]) is a staging option, but a constantly polling workflow engine would likely exceed it in production (GUESS). Render's free Key Value loses all data on restart ([S20]). Pay for managed Redis only when the VM is replaced by managed hosting.

*Trade-offs.* It is one more stateful container to monitor, and it competes for the VM's memory.

### 6. Background jobs and task queues

| Option | Sca | Rel | Sec | DevP | Mnt | Eco | AI | Perf | Ops | HCost | DCost | Flex | Lock | Supp | Test | **Weighted** |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| **Medusa workflows + scheduled jobs (Redis workflow engine) in a separate worker process** | 4 | 4 | 4 | 5 | 4 | 4 | 4 | 4 | 5 | 5 | 5 | 3 | 3 | 3 | 4 | **86** |
| BullMQ on Redis, self-managed queues | 4 | 4 | 4 | 3 | 3 | 4 | 4 | 5 | 4 | 5 | 3 | 4 | 5 | 4 | 4 | **77** |
| Managed durable execution (Trigger.dev or Inngest) | 4 | 4 | 4 | 4 | 4 | 4 | 5 | 4 | 4 | 3 | 4 | 4 | 2 | 3 | 3 | **77** |
| Temporal | 5 | 5 | 4 | 2 | 3 | 4 | 4 | 5 | 2 | 3 | 2 | 5 | 4 | 3 | 4 | **68** |

**Recommendation: Medusa workflows and scheduled jobs, executed by a separate worker process** (same codebase, worker mode; training knowledge, V-2). Workflows give step-level retries, compensation (rollback) and durable state. These are exactly the properties long AI and supplier operations need. Because the same tool covers commerce and our custom jobs, there is one mental model for agents.

*Trade-offs.* Medusa's workflow engine is less observable and less proven at very high volumes than Temporal, and it ties job code to Medusa (Lock 3). Trigger.dev (Free $0 with $5 credit, Hobby $10, Pro $50/month, [S18]) and Inngest (Free 50k executions, Pro from $99/month, [S19]) give better dashboards for long AI runs and are the first fallback if Medusa workflows prove limiting. Temporal is the strongest but the most operationally heavy option.

### 7. Event-driven architecture and messaging

| Option | Sca | Rel | Sec | DevP | Mnt | Eco | AI | Perf | Ops | HCost | DCost | Flex | Lock | Supp | Test | **Weighted** |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| **Medusa event bus on Redis, in-process subscribers, events emitted after commit** | 3 | 4 | 4 | 5 | 4 | 4 | 4 | 4 | 5 | 5 | 5 | 3 | 3 | 3 | 4 | **85** |
| Managed Kafka / Redpanda 💰 | 5 | 5 | 4 | 2 | 3 | 4 | 3 | 5 | 1 | 1 | 2 | 5 | 4 | 4 | 3 | **61** |
| Cloud queue/topic service (AWS SNS+SQS, GCP Pub/Sub) | 5 | 5 | 4 | 3 | 3 | 4 | 3 | 4 | 3 | 4 | 3 | 4 | 2 | 4 | 3 | **71** |

**Recommendation: Medusa's Redis-backed event bus, with subscribers in the worker.** Modules communicate by domain events (`order.placed`, `product.published`, `research.candidate.scored`), and long reactions run as workflows. Events are emitted only after the database transaction commits, and every subscriber is idempotent (keyed by event ID), so redelivery is harmless.

*Trade-offs.* There is no long-term event log or replay like Kafka offers. If we later need replay for analytics, we persist an `event_log` table (append-only) rather than introducing Kafka. A managed broker only becomes justified when parts of the system are split into separately deployed services, which this blueprint deliberately postpones.

### 8. AI model and agent orchestration

| Option | Sca | Rel | Sec | DevP | Mnt | Eco | AI | Perf | Ops | HCost | DCost | Flex | Lock | Supp | Test | **Weighted** |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| **Official Anthropic TypeScript SDK behind a thin internal `ai` module, run as workflow steps** | 4 | 4 | 5 | 4 | 5 | 4 | 5 | 4 | 5 | 4 | 4 | 4 | 4 | 4 | 4 | **87** |
| Vercel AI SDK (provider-agnostic) | 4 | 4 | 4 | 4 | 4 | 4 | 4 | 4 | 4 | 4 | 4 | 5 | 4 | 4 | 4 | **81** |
| LangChain.js / LangGraph.js | 4 | 3 | 4 | 3 | 2 | 5 | 4 | 3 | 3 | 4 | 3 | 4 | 4 | 4 | 3 | **69** |
| Claude Agent SDK as the runtime for business agents | 3 | 3 | 3 | 4 | 3 | 3 | 5 | 3 | 3 | 3 | 4 | 3 | 2 | 3 | 3 | **66** |

**Recommendation: the official Anthropic TypeScript SDK behind a thin internal `ai` module.** The module owns model routing, prompt templates (versioned in the repo), structured-output validation, token/cost logging, per-feature budgets and kill switches. AI calls run as Medusa workflow steps, so retries, timeouts and human-approval pauses are handled by the job system. Current list prices per million tokens ([S1]): Haiku 5.5 $0.10 in / $0.50 out (≤100k-token prompts), Sonnet 5.5 $2 / $10, Opus 5.5 $4 / $20, Fable 5.2 $8 / $40. The Batch API halves both ([S1]), which suits overnight bulk research and content runs. Prompt caching cuts repeated system prompts to a fraction of input price ([S1]). Default routing: Haiku for classification and extraction, Sonnet for content and evaluation, Opus only for high-stakes reasoning (selection rationale, anomaly review).

**Free-only rule conflict.** The Claude API has no free tier on the pricing page ([S1]); every runtime AI call is paid per token. This is the one component that cannot be $0 once AI features run automatically. Until the owner approves an AI usage budget, the `ai` module ships with a budget of $0, so AI features are disabled and everything else still works. Development of the platform itself uses Claude Code sessions, which the owner already has.

*Trade-offs.* We write and maintain our own small orchestration layer instead of adopting a framework. The Vercel AI SDK scores close and is provider-agnostic. It is the fallback if a second model provider becomes a requirement. LangChain adds abstraction churn that makes agent-written code harder to review. The Claude Agent SDK is excellent for coding agents (our engineering process) but gives runtime business agents broad tool access by default, which is the wrong default for agents that could spend money.

### 9. Vector search (if justified)

| Option | Sca | Rel | Sec | DevP | Mnt | Eco | AI | Perf | Ops | HCost | DCost | Flex | Lock | Supp | Test | **Weighted** |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| **Defer; when needed, pgvector in the same Postgres + Voyage AI embeddings** | 3 | 4 | 4 | 5 | 5 | 4 | 5 | 3 | 5 | 5 | 5 | 4 | 4 | 4 | 4 | **89** |
| Pinecone (managed vector DB) | 5 | 4 | 4 | 4 | 4 | 4 | 5 | 5 | 4 | 3 | 4 | 3 | 2 | 4 | 3 | **78** |
| Search engine with vector support (Meilisearch / Typesense / Algolia) | 4 | 4 | 4 | 4 | 4 | 4 | 4 | 5 | 3 | 3 | 4 | 4 | 3 | 4 | 3 | **76** |

**Recommendation: do not add vector search until a concrete feature needs it.** Likely first needs are duplicate-product detection and semantic product search. At that point use the pgvector extension in the same Postgres. Anthropic does not offer an embedding model and points to Voyage AI ([S2]), so embeddings would come from Voyage, which is usage-priced and therefore needs owner budget approval when the feature is proposed. pgvector is an open-source extension we install in our own Postgres, so it costs $0.

*Trade-offs.* pgvector shares resources with the transactional database and is slower than a dedicated vector store at large scale. That is acceptable for a catalogue measured in thousands to low millions of rows (GUESS). Pinecone and search engines add a vendor and sync pipeline before we know we need them.

### 10. File and object storage

| Option | Sca | Rel | Sec | DevP | Mnt | Eco | AI | Perf | Ops | HCost | DCost | Flex | Lock | Supp | Test | **Weighted** |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| **Cloudflare R2 via Medusa's S3-compatible file provider** | 5 | 5 | 4 | 4 | 5 | 4 | 4 | 4 | 4 | 5 | 4 | 4 | 4 | 4 | 4 | **86** |
| AWS S3 (+ CloudFront) | 5 | 5 | 5 | 4 | 5 | 5 | 4 | 4 | 3 | 3 | 4 | 4 | 3 | 5 | 4 | **84** |
| Local disk on the app host | 1 | 2 | 3 | 5 | 3 | 2 | 3 | 3 | 4 | 4 | 5 | 2 | 4 | 3 | 4 | **67** |

**Recommendation: Cloudflare R2**, through Medusa's S3-compatible file provider (training knowledge, V-1). Product images and generated media are read-heavy, and R2 charges no egress ([S13]): $0.015/GB-month storage, Class A $4.50/M and Class B $0.36/M requests, with a free tier of 10 GB-month plus 1M Class A and 10M Class B requests per month ([S13]). Cloudflare can also serve DNS and CDN for storefront domains.

*Trade-offs.* It is a second infrastructure vendor next to the host. S3 is the reference implementation with the richest IAM model, but egress costs grow with image traffic. Local disk is unacceptable for multi-instance hosting.

### 11. Authentication and authorisation

| Option | Sca | Rel | Sec | DevP | Mnt | Eco | AI | Perf | Ops | HCost | DCost | Flex | Lock | Supp | Test | **Weighted** |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| **Medusa auth module (admin users, customers, publishable + secret API keys, OAuth providers)** | 4 | 4 | 4 | 5 | 4 | 4 | 4 | 4 | 5 | 5 | 5 | 4 | 4 | 3 | 4 | **87** |
| Clerk | 4 | 4 | 5 | 4 | 4 | 4 | 4 | 4 | 4 | 3 | 4 | 3 | 2 | 4 | 3 | **77** |
| Auth0 / Okta | 5 | 5 | 5 | 3 | 4 | 5 | 4 | 4 | 4 | 2 | 3 | 3 | 2 | 5 | 3 | **76** |

**Recommendation: Medusa's auth module.** Admin users and customers authenticate through it (email/password plus OAuth providers such as Google). Storefronts use publishable API keys scoped to their sales channel. Integrations and internal automation use secret API keys (training knowledge, V-1). Authorisation: storefront APIs are customer-scoped; admin APIs require an authenticated admin user; AI agents and integrations get their own API keys with the narrowest routes, never an admin login. Fine-grained admin RBAC is not needed while the owner is the only human operator. Revisit when staff join.

*Trade-offs.* We operate auth ourselves: password resets, rate limiting and MFA for admins need deliberate setup (MFA support to be verified, V-7). Clerk or Auth0 provide polished MFA/SSO but add per-user cost, a vendor in the checkout path and a second identity store to keep in sync with Medusa customers.

### 12. API architecture

| Option | Sca | Rel | Sec | DevP | Mnt | Eco | AI | Perf | Ops | HCost | DCost | Flex | Lock | Supp | Test | **Weighted** |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| **REST (Medusa Store + Admin APIs, custom routes) + typed JS SDK + OpenAPI; signed webhooks inbound** | 4 | 4 | 4 | 5 | 4 | 5 | 5 | 4 | 5 | 5 | 5 | 4 | 5 | 5 | 4 | **92** |
| GraphQL gateway | 4 | 4 | 3 | 3 | 3 | 4 | 4 | 4 | 3 | 4 | 3 | 4 | 4 | 4 | 3 | **70** |
| tRPC | 3 | 4 | 4 | 4 | 3 | 3 | 4 | 4 | 4 | 5 | 4 | 2 | 3 | 3 | 4 | **74** |

**Recommendation: REST.** We use Medusa's Store API (public, publishable-key scoped) and Admin API (authenticated), plus custom REST routes for our own modules, consumed through Medusa's typed JS SDK. Contracts are documented as OpenAPI. Inbound integrations (Stripe, suppliers, ad platforms) arrive as signed webhooks, which are verified, stored and processed asynchronously by a workflow.

*Trade-offs.* REST can over- or under-fetch for rich storefront pages. We handle that with tailored custom routes, not a second API style. GraphQL adds a schema and resolver layer and a larger security surface (query cost limits). tRPC ties clients to TypeScript and to our server code, which hurts third-party integrations.

### 13. Payments integration approach

| Option | Sca | Rel | Sec | DevP | Mnt | Eco | AI | Perf | Ops | HCost | DCost | Flex | Lock | Supp | Test | **Weighted** |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| **Stripe through Medusa's Stripe payment provider (hosted fields; no card data touches our servers)** | 5 | 5 | 5 | 5 | 4 | 5 | 4 | 4 | 5 | 4 | 5 | 4 | 3 | 5 | 5 | **92** |
| Adyen | 5 | 5 | 5 | 3 | 4 | 4 | 3 | 4 | 3 | 3 | 3 | 4 | 3 | 4 | 4 | **75** |
| PayPal or Mollie as primary processor | 4 | 4 | 4 | 4 | 4 | 4 | 3 | 4 | 4 | 4 | 4 | 3 | 3 | 4 | 3 | **76** |

**Recommendation: Stripe through Medusa's Stripe payment provider**, using Stripe-hosted payment fields so card data never reaches our servers (keeps PCI scope minimal). Standard pricing is 1.5% + €0.25 for standard EEA cards, 2.5% + €0.25 for UK cards and 3.15% + €0.25 for international cards (+2% when currency conversion is needed), with no monthly fee ([S14]). Free-only rule: Stripe has no setup or monthly fee ([S14]); fees are deducted per transaction from revenue, so it adds no fixed recurring cost. Refunds and captures are workflow steps with idempotency keys and, above a threshold, human approval.

*Trade-offs.* Stripe can freeze accounts for high-risk patterns that are common in automated dropshipping. That is a real business risk, mitigated by clear supplier lead times, refund policy and a second processor (PayPal) added later through Medusa's provider interface. Adyen suits larger volumes but has a heavier onboarding process.

### 14. Analytics and observability

| Option | Sca | Rel | Sec | DevP | Mnt | Eco | AI | Perf | Ops | HCost | DCost | Flex | Lock | Supp | Test | **Weighted** |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| **OpenTelemetry + Sentry (errors, traces) + host logs + PostHog (product analytics); business KPIs from Postgres** | 4 | 4 | 4 | 5 | 4 | 4 | 4 | 4 | 4 | 5 | 5 | 4 | 4 | 4 | 4 | **86** |
| Datadog 💰 | 5 | 5 | 5 | 4 | 4 | 5 | 4 | 5 | 4 | 1 | 4 | 3 | 2 | 5 | 4 | **80** |
| Grafana Cloud (logs, metrics, traces) | 5 | 4 | 4 | 3 | 3 | 4 | 4 | 5 | 3 | 4 | 3 | 5 | 4 | 4 | 4 | **75** |

**Recommendation: free tiers only.** OpenTelemetry instrumentation exports to **Sentry Developer** (free, one user, 5k errors, 5M spans, 30-day lookback, [S15]). **PostHog** free covers 1M analytics events and 5K session recordings per month with no credit card ([S16]), and Medusa lists a PostHog analytics module "For Production" ([S23]). Container logs stay on the VM with rotation. Business KPIs (margin per product, ROAS per campaign, conversion per storefront) live in our `analytics` module as Postgres rollup tables, so agents and the owner query one source. An external uptime check uses a free monitor (GUESS: many exist; choose at launch).

*Paid trigger.* More than one person needs Sentry access (Team $29/month, [S15]), or more than 1M events/month.

*Trade-offs.* That is three tools instead of one, and log search on the VM is basic. Datadog unifies everything but is the most expensive option. Because everything is OpenTelemetry, changing the backend later is a configuration change.

### 15. Automated testing

| Option | Sca | Rel | Sec | DevP | Mnt | Eco | AI | Perf | Ops | HCost | DCost | Flex | Lock | Supp | Test | **Weighted** |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| **Jest + Medusa test utils (backend), Vitest (frontend, packages), Playwright (E2E), recorded fixtures for integrations** | 4 | 4 | 4 | 4 | 4 | 5 | 5 | 4 | 4 | 5 | 4 | 4 | 5 | 5 | 5 | **86** |
| Vitest everywhere + Playwright (override Medusa's Jest defaults) | 4 | 4 | 4 | 4 | 4 | 4 | 5 | 5 | 4 | 5 | 3 | 4 | 5 | 4 | 4 | **83** |
| Cypress for E2E instead of Playwright | 3 | 4 | 4 | 3 | 4 | 4 | 4 | 3 | 4 | 4 | 4 | 4 | 4 | 4 | 3 | **75** |

**Recommendation: Jest with Medusa's integration-test utilities for the backend** (Medusa's documented default; training knowledge, V-1), **Vitest for the storefront and shared packages, and Playwright for end-to-end checkout and admin flows** (Playwright and Chromium are pre-installed in the Claude Code cloud environment, so agents can run E2E tests without setup). External APIs (suppliers, ad platforms, Stripe) are tested against recorded fixtures and contract tests. No test calls a live paid API.

*Trade-offs.* Two unit-test runners. We accept this to stay on Medusa's supported path rather than fight it (the Vitest-everywhere option scores close). E2E suites are slow, so CI runs a smoke subset on every PR and the full suite on merge.

### 16. CI/CD

| Option | Sca | Rel | Sec | DevP | Mnt | Eco | AI | Perf | Ops | HCost | DCost | Flex | Lock | Supp | Test | **Weighted** |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| **GitHub Actions + Turborepo task cache + host deploy on merge** | 4 | 4 | 4 | 5 | 4 | 5 | 5 | 4 | 5 | 4 | 5 | 4 | 3 | 5 | 5 | **90** |
| GitLab CI (would require moving the repository) | 4 | 4 | 4 | 3 | 4 | 4 | 4 | 4 | 3 | 4 | 3 | 4 | 4 | 4 | 4 | **74** |
| CircleCI / Buildkite | 5 | 4 | 4 | 3 | 3 | 4 | 4 | 5 | 3 | 3 | 3 | 4 | 3 | 4 | 4 | **72** |

**Recommendation: GitHub Actions**, sized to the free quota. For GitHub Free, private repositories get **$12/month of included compute**, which is about 2,000 Linux 2-core minutes at $0.006/minute (our arithmetic), and public repositories are free ([S17]). The owner has kept the repository private on GitHub Free (owner decision P1-01, 2026-11-26), so CI must stay under that quota. The budget rules: run on pull requests and on pushes to the default branch only. Cancel superseded runs (`concurrency`). Use path filters, plus Turborepo so only affected packages are checked. Do not use OS/version matrices. Run Playwright E2E on merge or nightly, not on every PR push. Put light jobs (docs check, lint) on the 1-core Linux runner if available, at $0.002/minute ([S17]; availability to verify, V-8). **GUESS** usage at the start: 600–1,500 minutes/month. Deploy is a manual-approval GitHub Actions job that connects to the VM over SSH and runs `git pull && docker compose up -d --build`.

*Paid trigger.* Sustained usage above about 1,800 minutes/month. First optimise, then consider a self-hosted runner on the free VM (runner minutes are free, but this adds security exposure; owner decision), and only then paid minutes.

*Trade-offs.* The tight quota means fewer CI runs per change. Agents must run checks locally before pushing.

### 17. Hosting and deployment

| Option | Sca | Rel | Sec | DevP | Mnt | Eco | AI | Perf | Ops | HCost | DCost | Flex | Lock | Supp | Test | **Weighted** |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| **Now: local + Claude Code cloud sessions + GitHub Actions. At launch: one Oracle Cloud Always Free Arm VM running Docker Compose, behind Cloudflare Free** ✅ | 2 | 3 | 3 | 4 | 3 | 4 | 4 | 4 | 2 | 5 | 4 | 4 | 4 | 3 | 4 | **70** |
| Render Free (web service + free Postgres/Key Value) ✅ not for production | 1 | 1 | 3 | 5 | 3 | 4 | 4 | 2 | 5 | 5 | 4 | 3 | 4 | 3 | 3 | **72** |
| Render paid (server, worker, storefront, Postgres, Key Value) 💰 | 4 | 4 | 4 | 5 | 4 | 4 | 4 | 4 | 5 | 3 | 5 | 4 | 4 | 3 | 4 | **84** |
| Vercel (storefront) + Railway (backend, Redis) + Neon (Postgres) 💰 | 4 | 4 | 4 | 5 | 4 | 5 | 4 | 5 | 3 | 3 | 4 | 4 | 3 | 4 | 4 | **80** |
| Medusa Cloud + Vercel 💰 | 4 | 5 | 5 | 5 | 5 | 4 | 4 | 4 | 5 | 1 | 5 | 3 | 2 | 3 | 4 | **84** |
| AWS (ECS Fargate, RDS, ElastiCache) 💰 | 5 | 5 | 5 | 2 | 3 | 5 | 4 | 5 | 1 | 2 | 2 | 5 | 3 | 5 | 3 | **67** |

**Recommendation under the owner's free-only rule: two phases, both $0 recurring.**

- **Now until the first live store (Phase 0):** nothing is hosted. Development runs in Docker Compose locally and in Claude Code cloud sessions, and CI runs on GitHub Actions. Optional shared staging uses Neon Free + Upstash Free + one Render Free web service. Render's free web services spin down after 15 minutes without traffic and take about a minute to start, within 750 free instance hours per month ([S20]). Background workers are not available on Render Free ([S20]), so staging runs Medusa in a single shared process.
- **First live store (Phase 1):** one **Oracle Cloud Always Free Ampere A1 VM**. Its allowance is 1,500 OCPU hours and 9,000 GB hours per month, "equivalent to 2 OCPUs and 12 GB of memory", plus 200 GB block storage and 10 TB outbound data per month ([S21]). The VM runs Docker Compose with the Medusa server, Medusa worker, Next.js storefront, Postgres, Redis and a TLS reverse proxy. Cloudflare's free plan provides DNS, CDN caching in front of the storefront, and R2 media storage.

*Why not the others.* Render's own docs say of free instances: "Do not use them for production applications" ([S20]). Its free Postgres expires after 30 days and free Key Value loses data on restart ([S20]). Railway Free includes only $1 of usage per month ([S9]). Medusa Cloud starts at $29/month and has background workers only on Scale "from $299/month" ([S5]). In the table, paid options score higher on reliability and ops. They are listed as **later scaling options** (💰), not defaults.

*Free-tier limits and paid triggers.* (1) **Idle reclamation**: Oracle may reclaim Always Free instances whose 95th-percentile CPU, network and memory use stay under 20% over 7 days ([S21]). A low-traffic shop could hit this, which is a real risk (TS-10). (2) "Out of host capacity" errors when creating the A1 instance; Oracle suggests a paid upgrade as a fix ([S21]). (3) A single VM is a single point of failure, with no SLA. The trigger to pay is when the store's revenue makes an hour of downtime cost more than managed hosting (Render paid ≈ $37/month on the smallest tiers, [S10]).

*Trade-offs.* This shifts work from money to operations: OS updates, TLS, backups, monitoring and restore drills become our job, documented as runbooks and automated where possible. Account sign-up terms for Oracle (identity/card verification) are to be checked by the owner (V-9).

### 18. Infrastructure management

| Option | Sca | Rel | Sec | DevP | Mnt | Eco | AI | Perf | Ops | HCost | DCost | Flex | Lock | Supp | Test | **Weighted** |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| **Docker Compose file + idempotent VM bootstrap script in the repo; OpenTofu when infrastructure grows** ✅ | 3 | 4 | 4 | 5 | 4 | 4 | 4 | 4 | 4 | 5 | 5 | 4 | 5 | 4 | 4 | **85** |
| Render Blueprint (`render.yaml`), tied to paid Render 💰 | 3 | 4 | 4 | 5 | 4 | 3 | 4 | 4 | 5 | 3 | 5 | 3 | 3 | 3 | 4 | **80** |
| Terraform / OpenTofu from day one | 5 | 4 | 4 | 3 | 4 | 5 | 4 | 4 | 3 | 5 | 3 | 5 | 5 | 5 | 4 | **80** |
| Pulumi (TypeScript) | 5 | 4 | 4 | 4 | 4 | 4 | 4 | 4 | 3 | 4 | 3 | 5 | 4 | 3 | 4 | **78** |
| Manual dashboard configuration | 2 | 2 | 2 | 4 | 1 | 2 | 2 | 4 | 3 | 5 | 4 | 2 | 3 | 3 | 1 | **54** |

**Recommendation: a `docker-compose.yml` plus an idempotent bootstrap script for the VM, committed to the repository.** The script covers packages, firewall, Docker, the backup cron job and a non-root deploy user. Every infrastructure change is therefore reviewed like code. Cloudflare DNS settings are recorded in `docs/operations/`. Introduce OpenTofu when there is more than one host or provider worth codifying.

*Trade-offs.* A shell bootstrap is less declarative than Terraform and drifts if someone changes the VM by hand. Rule: no manual changes except during an incident, and record them afterwards. Render Blueprints would be neater but tie us to paid Render for production.

### 19. Secrets management

| Option | Sca | Rel | Sec | DevP | Mnt | Eco | AI | Perf | Ops | HCost | DCost | Flex | Lock | Supp | Test | **Weighted** |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| **`.env` from `.env.example` locally, root-only `.env` on the VM, GitHub environment secrets for deploy; encrypted per-storefront credentials later** ✅ | 3 | 4 | 4 | 5 | 4 | 4 | 4 | 4 | 4 | 5 | 5 | 4 | 5 | 4 | 4 | **85** |
| Render environment groups (paid hosting) 💰 | 4 | 4 | 4 | 5 | 4 | 4 | 4 | 4 | 5 | 3 | 5 | 4 | 4 | 4 | 4 | **84** |
| Doppler or Infisical (free tiers exist, not verified) as central secret store | 4 | 4 | 5 | 4 | 4 | 4 | 4 | 4 | 4 | 3 | 4 | 4 | 3 | 3 | 4 | **79** |
| Cloud secrets manager + KMS (AWS) | 5 | 5 | 5 | 3 | 4 | 4 | 4 | 4 | 2 | 4 | 3 | 4 | 2 | 5 | 3 | **75** |

**Recommendation:** locally, `.env` is created from the committed `.env.example`, which holds placeholders only. On the VM, a root-only `.env` (mode 600) lives outside the repository checkout. CI/deploy secrets (SSH deploy key, VM host) are GitHub environment secrets with required owner approval for the production environment. Later, per-storefront and per-supplier credentials (supplier API keys, ad-account tokens) are stored encrypted in the database with an application-level key from the environment. AI agents never receive raw credentials; they call integration modules that hold them. GitHub secret scanning and push protection are configured as defined in `docs/security/security-baseline.md` (owned by AG-001-02; their actual state is verified by the CEO, not assumed here). All of this costs $0.

*Trade-offs.* There is no central rotation or audit trail. Doppler or Infisical would add that and are the upgrade once there are several environments or people (their free tiers were not verified).

### 20. Development environments

| Option | Sca | Rel | Sec | DevP | Mnt | Eco | AI | Perf | Ops | HCost | DCost | Flex | Lock | Supp | Test | **Weighted** |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| **Pinned Node LTS + pnpm (Corepack) + Turborepo + Docker Compose for Postgres/Redis + `.env.example`** | 4 | 4 | 4 | 5 | 4 | 5 | 5 | 4 | 4 | 5 | 5 | 4 | 5 | 5 | 5 | **90** |
| Nix / devbox | 4 | 5 | 4 | 3 | 3 | 3 | 4 | 4 | 3 | 5 | 3 | 4 | 5 | 2 | 4 | **73** |
| Cloud-only (Codespaces or Claude Code cloud sessions, no local setup) | 4 | 4 | 4 | 4 | 4 | 4 | 5 | 4 | 4 | 3 | 4 | 3 | 2 | 4 | 4 | **78** |

**Recommendation:** pin Node.js 26 LTS (`.nvmrc` + `engines`). Node 26 entered LTS in October 2026 and is supported to April 2029 ([S6]), *subject to Medusa supporting it* (V-1; fallback Node 24). Use pnpm via Corepack with a committed lockfile, Turborepo tasks (`dev`, `lint`, `typecheck`, `test`, `build`), Docker Compose for Postgres and Redis (the same file the VM uses, with a dev override), and `.env.example`. The same setup runs in Claude Code cloud sessions through a setup script, so agents and humans use identical commands. All tools are free and open source.

*Trade-offs.* Docker is needed for Postgres/Redis. Without Docker, a developer can use Neon Free as the development database. Nix gives perfect reproducibility at a steep learning cost.
## 5. Recommended stack and how it fits together

| Layer | Choice | Cost |
|---|---|---|
| Language/runtime | TypeScript on Node.js 26 LTS | Free, open source |
| Monorepo | pnpm workspaces + Turborepo | Free, open source |
| Backend | Medusa v2 modular monolith (server + worker) | Free, MIT core ([S4]) |
| Background work | Medusa workflows, subscribers, scheduled jobs (Redis workflow engine) | Free |
| Storefront | One Next.js app, multi-tenant by domain | Free, open source |
| Data | PostgreSQL (source of truth), Redis (events, workflow state, cache, locks), both in Docker | Free, open source |
| Media | Cloudflare R2 | Free tier ([S13]) |
| Edge | Cloudflare DNS + CDN | Free plan (V-10) |
| AI | Anthropic Claude via official TS SDK, internal `ai` module | **Paid per token, no free tier** ([S1]); budget $0 until approved |
| Payments | Stripe via Medusa payment provider | No monthly fee; per-transaction fees ([S14]) |
| Observability | OpenTelemetry → Sentry Developer; PostHog; KPI rollups in Postgres | Free tiers ([S15], [S16]) |
| Testing | Jest (backend), Vitest (frontend/packages), Playwright (E2E) | Free, open source |
| CI/CD | GitHub Actions within the private-repo quota; SSH deploy job | Free quota ([S17]) |
| Hosting | Phase 0: none (local, Claude Code, CI). Phase 1: Oracle Always Free Arm VM + Docker Compose | Free ([S21]) |
| IaC / secrets | `docker-compose.yml` + bootstrap script; `.env.example`; GitHub environment secrets | Free |

```mermaid
flowchart LR
  B[Shoppers] --> CF
  O[Owner] --> CF
  subgraph Cloudflare[Cloudflare Free]
    CF[DNS + CDN + TLS]
    R2[(R2 media)]
  end
  subgraph VM[Oracle Always Free Arm VM - Docker Compose]
    PX[Reverse proxy]
    SF[Next.js storefront<br/>multi-tenant by domain]
    API[Medusa server<br/>Store + Admin API, Admin UI]
    WK[Medusa worker<br/>workflows, subscribers, schedules]
    PG[(PostgreSQL)]
    RD[(Redis)]
  end
  CF --> PX
  PX --> SF
  PX --> API
  SF -- publishable key, REST --> API
  API --> PG
  WK --> PG
  API <--> RD
  WK <--> RD
  API --> R2
  WK --> R2
  WK -- nightly pg_dump --> R2
  WK --> CL[Anthropic Claude API]
  API <--> ST[Stripe]
  WK <--> EXT[Suppliers, marketplaces,<br/>ad platforms]
  API --> OBS[Sentry]
  WK --> OBS
  SF --> OBS
  SF --> PH[PostHog]
  GH[GitHub Actions] -- approved SSH deploy --> VM
```

How the parts interact:

1. **The storefront** resolves the request's domain to a storefront configuration (sales channel, publishable key, theme). It calls the Medusa Store API for catalogue, cart and checkout, and renders pages server-side. Cloudflare caches public pages and images at the edge, which keeps load on the single VM low. Card entry happens in Stripe-hosted fields.
2. **The Medusa server** handles synchronous API traffic only. Anything slow or external (AI calls, supplier orders, ad sync) is started as a workflow and executed by the worker.
3. **The worker** runs workflows triggered by events (`order.placed`), schedules (nightly research batch, nightly backup) or admin actions (approve product). It is the only component that talks to suppliers, ad platforms and the Claude API.
4. **Postgres** holds all durable state, including our custom modules' tables. **Redis** carries events and workflow state and is rebuildable.
5. **The `ai` module** is the single gateway to Claude. Every call records model, tokens, cost, prompt version and outcome, and is checked against per-feature budgets, which are $0 until the owner approves one. Money-moving actions are never executed directly by a model. The model proposes, a workflow validates, and above thresholds the owner approves.
6. **GitHub Actions** runs lint, type-check, tests and builds for affected packages on each PR, within the free quota. Deployment to the VM is a separate job that requires owner approval (§19 gate 7).

Full component design: [initial-system-blueprint.md](initial-system-blueprint.md).

## 6. Cost under the free-only rule

All figures are list prices and limits from primary sources accessed 2026-11-26 unless marked **GUESS**.

### Free tier per component, its limits and the point that forces a paid service

| Component | Free option used | Limits (cited) | Forces a paid service when |
|---|---|---|---|
| Source + CI | GitHub Free, private repo | $12/month included Actions compute ≈ 2,000 Linux 2-core minutes at $0.006/min; public repos free ([S17]) | CI needs > ~1,800 min/month after optimisation (GUESS usage 600–1,500) |
| Compute (Phase 1) | Oracle Always Free Ampere A1 | 1,500 OCPU-h + 9,000 GB-h/month ≈ 2 OCPU / 12 GB; 200 GB block storage; 10 TB egress/month; idle instances may be reclaimed ([S21]) | Revenue makes downtime costlier than managed hosting, or reclamation/capacity issues recur |
| Optional staging | Render Free web service | Spins down after 15 min idle, ~1 min spin-up, 750 instance-h/month, no background workers, "Do not use them for production" ([S20]) | Never used for production |
| Optional staging DB | Neon Free | 1 GB/project, 100 CU-h/project, 5 GB egress ([S7]) | Staging needs always-on compute |
| Optional staging Redis | Upstash Free | 250 MB, 500K commands/month ([S12]) | Command quota exceeded (likely with a polling worker, GUESS) |
| Database, Redis (Phase 1) | Self-hosted on the VM | Bounded by VM resources | Order volume makes self-managed backups a business risk → managed Postgres (Render from $6, [S10]) |
| Media | Cloudflare R2 | 10 GB-month, 1M Class A, 10M Class B requests per month; no egress fees ([S13]) | > 10 GB stored → $0.015/GB-month ([S13]) |
| DNS / CDN | Cloudflare Free plan | Not re-verified today (V-10) | Advanced WAF/bot rules needed |
| Errors / traces | Sentry Developer | 1 user, 5k errors, 5M spans, 30-day lookback ([S15]) | A second user, or error volume > 5k/month → Team $29/month ([S15]) |
| Product analytics | PostHog | 1M events, 5K recordings/month, no card ([S16]) | > 1M events/month |
| Background jobs fallback | Trigger.dev Free (only if V-2 fails) | $5/month credits, 20 concurrent runs ([S18]) | Credits exhausted |
| Payments | Stripe | No setup or monthly fee; 1.5% + €0.25 standard EEA cards, 2.5% + €0.25 UK, 3.15% + €0.25 international ([S14]) | Never a fixed fee; fees scale with revenue |

### What cannot be free

| Item | Why | Proposed handling |
|---|---|---|
| Claude API at runtime | No free tier ([S1]) | `ai` budget = $0 (AI features off) until the owner approves a cap. Worked example: evaluating 1,000 product candidates with Sonnet 5.5 at ~5k input / ~1k output tokens = 5 MTok × $2 + 1 MTok × $10 = **$20**; **$10** via Batch API ([S1]); a Haiku 5.5 pre-filter costs about $1 ([S1]) |
| Domain names | Registrars charge per year | **GUESS** ~$10–15 per domain per year; only needed at Phase 1 |
| Voyage embeddings | Usage-priced | Only if vector search is approved later |

**Total recurring infrastructure cost: $0 in Phase 0 and Phase 1**, plus owner-approved AI usage and domains.

### Later paid scaling options (not defaults)

| Trigger | Upgrade | Indicative price |
|---|---|---|
| Uptime matters more than $40/month | Render paid: server, worker, storefront from $7 each, Postgres from $6, Key Value from $10 ([S10]) | ≈ $37/month on smallest tiers; **GUESS** $60–130 sized for Medusa |
| Hands-off backend operation | Medusa Cloud: Develop from $29, Launch from $99, Scale (workers) from $299 per month ([S5]) | $299+/month for workers |
| Best Next.js hosting | Vercel Pro $20/month + usage ([S8]) | $20+/month |
| Enforced branch protection on a private repo | GitHub Pro (owner declined for now, P1-01) | See github.com/pricing |
| Team observability | Sentry Team ($29/month, [S15]) | $29/month |

## 7. Risks and trade-offs

| ID | Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|---|
| TS-1 | Medusa upgrade breaks custom modules | Medium | Medium | Pin versions; upgrade on a branch with full tests; keep custom logic in our own modules behind interfaces |
| TS-2 | Medusa workflow engine insufficient for long AI runs | Medium | Medium | Spike V-2; fallback to Trigger.dev Free for AI jobs only |
| TS-3 | Free VM too small or slow for Medusa + Next.js + Postgres + Redis | Low | Medium | Measure in spike (V-4); 12 GB RAM is generous (GUESS); Cloudflare edge caching offloads storefront traffic |
| TS-4 | Stripe account review or freeze for dropshipping patterns | Medium | High | Transparent shipping times and refund policy; second processor via provider interface before scaling ads |
| TS-5 | Runaway AI or ad spend from automation bugs | Medium | High | Per-feature budgets default $0 and kill switches in `ai`; ad-spend changes need approval above threshold; daily cost report |
| TS-6 | Shared storefront bug affects all stores | Medium | Medium | Per-storefront E2E smoke tests; staged rollout |
| TS-7 | Single VM, no SLA: outage or disk loss takes all stores down | Medium | High | Nightly `pg_dump` + media in R2; tested restore runbook (target: rebuild on a fresh VM in < 2 h, GUESS); paid hosting is the documented upgrade |
| TS-8 | Self-managed security (OS patches, SSH, firewall) neglected | Medium | High | Bootstrap script with unattended security updates, SSH keys only, firewall allowing only Cloudflare to reach HTTP(S); monthly patch check in the ops runbook |
| TS-9 | Admin MFA not available in Medusa auth | Medium | High | Verify (V-7); otherwise put admin behind an access layer with MFA (option to evaluate: Cloudflare Access free tier, not verified) |
| TS-10 | Oracle reclaims a low-traffic "idle" instance | Medium | High | Monitor utilisation; backups make rebuild possible; move to paid hosting if it happens once |
| TS-11 | Oracle "out of host capacity" when creating the instance | Medium | Low | Retry or choose another region; needed only at Phase 1 |
| TS-12 | CI quota exhausted, blocking merges | Medium | Medium | Budget rules in area 16; usage reviewed monthly in the checklist |

## 8. Rejected alternatives

| Alternative | Why rejected now | Would reconsider when |
|---|---|---|
| Custom NestJS (or Fastify) commerce core | Months rebuilding checkout, pricing, inventory and admin, with no differentiation | Medusa proves structurally limiting |
| Shopify for all stores | Paid per store (violates free-only); shared backend becomes cross-store sync; highest lock-in | Owner prefers buying a platform over owning one |
| Python/Django + Saleor | Two languages; GraphQL-only commerce API | Heavy data-science workloads; those can be a separate Python worker later |
| Microservices / Kubernetes | Ops burden unjustified for one founder | A module needs independent scaling or deployment |
| Kafka or cloud pub/sub | Broker ops and cost before any need | Services are split out |
| LangChain as AI framework | Abstraction churn; harder review | Isolated experiments only |
| Pinecone / dedicated vector DB | Extra vendor before a proven need | pgvector becomes a measured bottleneck |
| Render Free for production | Its docs say not to use free instances for production; free Postgres expires after 30 days; free Key Value loses data on restart ([S20]) | Never for production; fine for staging |
| Render paid, Medusa Cloud, Vercel Pro, AWS | Recurring cost (owner rule) | Listed in §6 as later scaling options |
| Clerk / Auth0 | Second identity store | Staff SSO, B2B accounts or compliance needs |

## 9. Migration and future scaling

- **Scale up first, then out.** On the VM, resources are already at the Always Free maximum, so the next step is paid hosting, not a bigger free VM. Server and storefront are stateless and scale horizontally there. The worker scales independently. Postgres scales vertically, then with read replicas for analytics.
- **Free VM → paid managed hosting.** Because everything runs as Docker containers configured by environment variables, moving to Render (or any container host) means redeploying the same images and restoring the Postgres dump. No code changes are needed.
- **Extracting a service.** Every custom domain (research, AI, advertising, suppliers) is a Medusa module with its own tables and a service interface. If one needs independent scaling or a different runtime, it moves behind the same interface into its own service, and only then do events move to a broker.
- **AI provider.** All model calls go through the `ai` module. Adding a provider is one adapter.
- **Analytics.** Rollup tables in Postgres first; a warehouse later (not evaluated now).

## 10. Items to verify after approval

These are statements based on training knowledge, or free-tier terms, that were not re-fetched today. A short, isolated spike (no product functionality) verifies them before the stack foundation is built. Any failure returns to the owner with a revised recommendation.

| ID | Verify | Fallback if false |
|---|---|---|
| V-1 | Current Medusa v2 docs: Postgres + Redis requirements, supported Node versions (26 vs 24), S3 file provider, Stripe provider, auth module features, OpenTelemetry, Jest test utilities | Pin Node 24; adapt module choices |
| V-2 | Medusa worker mode and workflow engine: long-running steps, retries, timeouts, visibility of failed runs | Trigger.dev or Inngest for AI/batch jobs |
| V-3 | Maintained Next.js starter storefront compatible with current Medusa | Build storefront on the Medusa JS SDK directly |
| V-4 | Memory/CPU footprint of the full Docker Compose stack on an Arm (aarch64) VM; all images available for Arm | Trim services; or paid hosting (owner decision) |
| V-5 | Next.js caching and revalidation in a self-hosted Node server behind Cloudflare | Disable ISR; rely on Cloudflare cache rules |
| V-6 | pgvector installs in our self-hosted Postgres image (only if vector search is approved) | Use the official pgvector Postgres image |
| V-7 | Admin MFA options | OAuth sign-in with an MFA-enforcing identity provider |
| V-8 | GitHub's 1-core Linux runner available for private repos on Free | Use standard 2-core runners within quota |
| V-9 | Oracle Cloud sign-up terms (identity or card verification) and Always Free availability in the chosen region | Owner decides; alternative is paid hosting |
| V-10 | Cloudflare Free plan terms for DNS, CDN and proxying a commercial store | Use the registrar's DNS; no CDN |
| V-11 | Medusa customer accounts can be scoped per storefront (the same email registering separately in different stores) | Custom storefront-scoped customer link plus registration rules in the `storefront` module |

## 11. Questions for the owner

1. **AI budget.** Runtime Claude API calls cannot be free. Should AI features stay off (budget $0) for now, or what monthly cap do you approve (e.g. $10–20 covers about 1,000 product evaluations, see §6)?
2. **Markets and currency.** Which countries and currencies do the first storefronts sell to? This sets the VM region, the Stripe account country, tax/VAT handling and legal pages.
3. **Framework coupling.** Do you accept building on Medusa (open source, MIT core) instead of rebuilding commerce basics, knowing upgrades follow its release cadence?
4. **Free hosting trade-off.** Do you accept a self-managed Oracle Always Free VM for the first live store (free, but no SLA, reclamation risk and more ops), with paid hosting only when revenue justifies it?
5. **Customer accounts across stores.** Should a shopper have one account across all storefronts, or should each storefront look fully independent?

### Owner decisions on these questions (2026-11-26)

The owner delegated questions 1, 2, 4 and 5 to the organisation ("you decide what you think is the best for it to get successful", 00:36 UTC, approvals thread). The decisions below were made within the free-only rule. Question 3 was answered by the owner directly on the approval card.

| # | Decision |
|---|---|
| 1 | **AI budget stays at $0** (the `ai` gate is off) until the first store has revenue. Product evaluation must work with rules and heuristics; Claude is an optional add-on that improves it when a budget exists |
| 2 | **First markets: Netherlands and Germany, EUR only.** EU VAT and GDPR apply from day one, and the data model stays ready for more countries and currencies. Hosting region: EU |
| 3 | **Medusa approved** (approval card, 00:35 UTC) |
| 4 | **The first live store may run on the free Oracle Cloud server**, with automated daily backups to Cloudflare R2 and a documented path to paid hosting once revenue covers it |
| 5 | **Separate customer accounts per store.** Stores look independent to shoppers and privacy handling stays simpler; the data model stays open to linking accounts later (see V-11) |

## 12. Sources

All accessed 2026-11-26.

- [S1] Anthropic, Claude API pricing: https://platform.claude.com/docs/en/about-claude/pricing
- [S2] Anthropic, Embeddings: https://platform.claude.com/docs/en/build-with-claude/embeddings
- [S3] Medusa, Announcing Medusa v2.18 (23 July 2026): https://medusajs.com/blog/announcing-medusa-v2.18
- [S4] Medusa GitHub repository (MIT core, ~36.5k stars): https://github.com/medusajs/medusa
- [S5] Medusa Cloud pricing: https://medusajs.com/pricing
- [S6] Node.js, Evolving the Node.js release schedule: https://nodejs.org/en/blog/announcements/evolving-the-nodejs-release-schedule
- [S7] Neon pricing: https://neon.com/pricing
- [S8] Vercel pricing: https://vercel.com/pricing
- [S9] Railway pricing plans: https://docs.railway.com/pricing/plans
- [S10] Render pricing: https://render.com/pricing
- [S11] Supabase pricing: https://supabase.com/pricing
- [S12] Upstash Redis pricing: https://upstash.com/pricing/redis
- [S13] Cloudflare R2 pricing: https://developers.cloudflare.com/r2/pricing/
- [S14] Stripe pricing (Germany/EEA page): https://stripe.com/en-DE/pricing
- [S15] Sentry pricing: https://sentry.io/pricing/
- [S16] PostHog pricing: https://posthog.com/pricing
- [S17] GitHub Docs, GitHub Actions billing: https://docs.github.com/en/billing/concepts/product-billing/github-actions
- [S18] Trigger.dev pricing: https://trigger.dev/pricing
- [S19] Inngest pricing: https://www.inngest.com/pricing
- [S20] Render Docs, Deploy for Free: https://render.com/docs/free
- [S21] Oracle Cloud Infrastructure, Always Free Resources: https://docs.oracle.com/en-us/iaas/Content/FreeTier/resourceref.htm
- [S22] Cloudflare Workers pricing (Free: 100,000 requests/day, 10 ms CPU per invocation; considered for storefront hosting, not chosen): https://developers.cloudflare.com/workers/platform/pricing/
- [S23] Medusa Docs, Infrastructure Modules: https://docs.medusajs.com/resources/architectural-modules
- [S24] Medusa Docs, In-Memory Workflow Engine Module: https://docs.medusajs.com/resources/architectural-modules/workflow-engine/in-memory

[S1]: https://platform.claude.com/docs/en/about-claude/pricing
[S2]: https://platform.claude.com/docs/en/build-with-claude/embeddings
[S3]: https://medusajs.com/blog/announcing-medusa-v2.18
[S4]: https://github.com/medusajs/medusa
[S5]: https://medusajs.com/pricing
[S6]: https://nodejs.org/en/blog/announcements/evolving-the-nodejs-release-schedule
[S7]: https://neon.com/pricing
[S8]: https://vercel.com/pricing
[S9]: https://docs.railway.com/pricing/plans
[S10]: https://render.com/pricing
[S11]: https://supabase.com/pricing
[S12]: https://upstash.com/pricing/redis
[S13]: https://developers.cloudflare.com/r2/pricing/
[S14]: https://stripe.com/en-DE/pricing
[S15]: https://sentry.io/pricing/
[S16]: https://posthog.com/pricing
[S17]: https://docs.github.com/en/billing/concepts/product-billing/github-actions
[S18]: https://trigger.dev/pricing
[S19]: https://www.inngest.com/pricing
[S20]: https://render.com/docs/free
[S21]: https://docs.oracle.com/en-us/iaas/Content/FreeTier/resourceref.htm
[S22]: https://developers.cloudflare.com/workers/platform/pricing/
[S23]: https://docs.medusajs.com/resources/architectural-modules
[S24]: https://docs.medusajs.com/resources/architectural-modules/workflow-engine/in-memory
