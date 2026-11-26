# Initial system blueprint

Status: proposed
Owner: CTO / Architect (AG-001-03)
Note: stack and architecture style approved 2026-11-26 (ADR-0001, ADR-0002); this blueprint's details remain proposals.
Topic: system-blueprint
Prompt: PROMPT-001 §11 · Task: T-001-03 · Date: 2026-11-26

> **Proposal. Only the stack ([ADR-0001](adr/ADR-0001-technology-stack.md), D-010) and the modular-monolith style ([ADR-0002](adr/ADR-0002-architecture-style.md), D-013) are approved.** Component details below are proposals, and none is implemented beyond the empty skeleton in `apps/`. Guest checkout only for first stores (D-016) overrides any per-store account design below. Material commitments need owner approval (PROMPT-001 §19 gate 2).

## Contents

1. [Architecture style](#1-architecture-style)
2. [Runtime view](#2-runtime-view)
3. [Logical components](#3-logical-components)
4. [Data ownership](#4-data-ownership)
5. [API boundaries](#5-api-boundaries)
6. [Event flows](#6-event-flows)
7. [Shared versus storefront-specific data](#7-shared-versus-storefront-specific-data)
8. [Storefront isolation](#8-storefront-isolation)
9. [Failure handling](#9-failure-handling)
10. [Scaling strategy](#10-scaling-strategy)
11. [Security boundaries](#11-security-boundaries)
12. [Open points](#12-open-points)

## 1. Architecture style

| Option | Fit for AutoCommerce now | Main cost |
|---|---|---|
| **Modular monolith** (one backend codebase and database; strict module boundaries; separate API and worker processes) | **Best.** One deployable, one database, transactional consistency for orders, simple local development for agents, fits one free VM | Discipline needed to keep modules from reaching into each other's tables |
| Service-oriented architecture (a few coarse services: commerce, research/AI, marketing) | Premature. Three deployables, network calls and eventual consistency without a scaling need | More ops, more failure modes, more CI minutes |
| Microservices | Unsuitable for a single founder with AI agents | Distributed tracing, per-service pipelines, broker; high cost |
| Serverless functions around a hosted DB | Poor fit for long AI and supplier workflows; time limits; vendor-specific | Cold starts, fragmented code, paid tiers at scale |

**Proposal: modular monolith on Medusa v2.** The same codebase runs as an **API server** and a **worker**, plus a separate **storefront** app. Module boundaries follow the components below and are enforced by rules:

- A module owns its tables. Other modules use its service interface or its events, never its tables directly.
- Cross-module links use Medusa's module link mechanism (training knowledge, V-1 in the stack evaluation) instead of foreign keys across modules.
- Each module has its own test suite and can be extracted into a service later without changing its callers.

Extraction criteria (any one): a module needs independent scaling, needs a different runtime (e.g. Python data science), has a different availability requirement, or its deploy cadence blocks others.

## 2. Runtime view

```mermaid
flowchart TB
  subgraph Edge[Cloudflare Free]
    DNS[DNS, TLS, CDN cache]
    R2[(R2: media, backups)]
  end
  subgraph Host[Free VM - Docker Compose]
    PX[Reverse proxy]
    SF[Storefront app<br/>Next.js, all stores]
    API[Medusa API server<br/>Store API, Admin API, Admin UI]
    WK[Medusa worker<br/>workflows, subscribers, schedules]
    PG[(PostgreSQL<br/>source of truth)]
    RD[(Redis<br/>events, workflow state, cache, locks)]
  end
  EXT[External: Stripe, suppliers, marketplaces,<br/>ad platforms, Claude API, email]
  DNS --> PX --> SF & API
  SF --> API
  API --> PG & RD & R2
  WK --> PG & RD & R2
  WK <--> EXT
  API <--> EXT
```

Only the API server receives inbound webhooks. Only the worker makes slow outbound calls. Neither Postgres nor Redis is reachable from the internet.

## 3. Logical components

| # | Component | Realised as (proposed) | Responsibilities | Owns data |
|---|---|---|---|---|
| 1 | Storefront layer | `apps/storefront` (Next.js) | Render each store by domain; catalogue browsing, cart, checkout UI, account pages, SEO, legal pages; no business logic beyond presentation | None (reads via Store API); storefront config is owned by #2 |
| 2 | Shared backend | `apps/backend` (Medusa app) | Hosts all modules; API server and worker processes; storefront registry (`storefront` module: domain, sales channel, theme, content) | Storefront registry |
| 3 | Product catalogue | Medusa product, pricing, inventory, sales channel, region modules | Products, variants, prices per region/store, stock, availability per sales channel | Products, prices, inventory |
| 4 | Product research and evaluation | Custom `research` module | Candidate intake from sources, signal collection (price, demand, competition, shipping time), scoring, decision log; never publishes on its own | Candidates, signals, scores, decisions |
| 5 | AI orchestration | Custom `ai` module | Single gateway to Claude: model routing, versioned prompts, structured-output validation, cost logging, budgets, kill switches, Batch API jobs | AI runs, prompt versions, budgets |
| 6 | Content generation | Custom `content` module | Product copy, images metadata, SEO text per storefront; review states (draft → approved → published) | Content items, revisions, review state |
| 7 | Marketing automation | Custom `marketing` module | Organic channels (email, social posts), schedules, templates; sends only approved content | Campaign plans, schedules, send log |
| 8 | Advertising integrations | Custom `advertising` module + per-platform adapters | Campaign sync, spend and performance ingestion, optimisation proposals; spend changes go through approval rules | Ad accounts (refs), campaigns, metrics, spend limits |
| 9 | Order management | Medusa order, cart, payment, fulfilment modules | Checkout, payment capture, order lifecycle, returns, refunds (workflow with approval above threshold) | Orders, payments, returns |
| 10 | Supplier and fulfilment integrations | Custom `supplier` module + Medusa fulfilment provider per supplier | Supplier catalogue sync, supplier order placement, tracking ingestion, stock sync | Supplier records, supplier SKUs, supplier orders |
| 11 | Customer and account management | Medusa customer + auth modules | Customer accounts, addresses, consents, admin users, API keys | Customers, identities, keys |
| 12 | Analytics and reporting | Custom `analytics` module + PostHog | KPI rollups (margin, conversion, ROAS, AI cost per outcome), daily owner report | Rollup tables |
| 13 | Background processing | Medusa worker: workflows, subscribers, scheduled jobs | Run all slow, external or scheduled work with retries and compensation | Workflow executions (engine-owned) |
| 14 | Data storage | Postgres, Redis, R2 | Durable state, ephemeral state, media and backups | Infrastructure |
| 15 | Monitoring and operational control | Sentry (OpenTelemetry), health endpoints, `ops` module | Errors, traces, uptime, alerting; **control panel** in Admin: feature kill switches, AI/ad budgets, paused integrations, failed-workflow queue | Feature flags, kill-switch state, incident log |

```mermaid
flowchart LR
  subgraph Backend[apps/backend - modular monolith]
    direction TB
    STF[storefront registry]
    CAT[catalogue<br/>Medusa core]
    ORD[orders and payments<br/>Medusa core]
    CUS[customers and auth<br/>Medusa core]
    RES[research]
    AI[ai]
    CON[content]
    MKT[marketing]
    ADV[advertising]
    SUP[supplier]
    ANA[analytics]
    OPS[ops controls]
  end
  RES -- uses --> AI
  CON -- uses --> AI
  ADV -- proposals via --> AI
  RES -- approved product --> CAT
  CON -- approved content --> CAT
  ORD -- order placed --> SUP
  SUP -- stock and tracking --> CAT
  SUP -- tracking --> ORD
  ADV -- metrics --> ANA
  ORD -- sales --> ANA
  AI -- cost --> ANA
  OPS -. budgets and kill switches .-> AI & ADV & MKT & SUP
```

## 4. Data ownership

- **Postgres is the only source of truth.** Redis and caches are rebuildable. R2 holds media and backups, referenced from Postgres.
- **Each module owns its tables** (section 3, last column) and exposes a service interface. Cross-module reads go through services or module links, not joins into foreign tables.
- **Commerce core data** (products, prices, inventory, orders, customers) belongs to Medusa core modules. Our modules never write those tables directly; they call Medusa workflows (e.g. "create product", "update inventory").
- **Audit data** (research decisions, AI runs, approvals, spend changes, refunds) is append-only.
- **Personal data** lives only in the customer and order modules. Research, AI and analytics use pseudonymous IDs. Prompts sent to Claude must not include customer PII unless a specific, approved feature requires it.

## 5. API boundaries

| Boundary | Consumers | Auth | Notes |
|---|---|---|---|
| Store API (Medusa) | Storefront app, browsers | Publishable API key per sales channel; customer session for account routes | Public surface; rate limited; read-mostly |
| Admin API (Medusa + custom admin routes) | Admin UI, owner, internal tools | Admin user session or secret API key | Never exposed to storefront code |
| Custom module services | Other modules (in-process) | n/a (same process) | The only allowed cross-module access path |
| Webhook endpoints | Stripe, suppliers, ad platforms | Provider signature verification + replay window | Persist the raw event, acknowledge fast, process in a workflow |
| Outbound adapters | Worker only | Per-integration credentials held by the module | Rate limits, timeouts, circuit breaker per adapter |
| AI gateway (`ai` module) | Other modules | n/a | Only path to Claude; enforces budgets and logging |

Contracts for custom routes are documented as OpenAPI. Breaking changes need a version bump and a migration note.

## 6. Event flows

Events are emitted only after their transaction commits. Subscribers are idempotent (deduplicated by event ID) and start workflows for anything non-trivial.

### Product research to published product

```mermaid
sequenceDiagram
  participant SCH as Scheduler (worker)
  participant RES as research
  participant AI as ai
  participant OWN as Owner (Admin)
  participant CON as content
  participant CAT as catalogue
  participant SF as storefront
  SCH->>RES: nightly research run
  RES->>RES: collect candidates and signals (supplier, marketplace APIs)
  RES->>AI: score candidates (Haiku pre-filter, Sonnet evaluation, Batch API)
  AI-->>RES: structured scores + rationale (cost logged)
  RES-->>OWN: research.candidate.shortlisted
  OWN->>RES: approve candidate for store X (human gate)
  RES->>CON: research.candidate.approved
  CON->>AI: generate copy and SEO for store X
  CON-->>OWN: content.draft.ready
  OWN->>CON: approve content
  CON->>CAT: create product in sales channel X (Medusa workflow)
  CAT-->>SF: product.published → revalidate pages
```

### Order to fulfilment

```mermaid
sequenceDiagram
  participant SF as storefront
  participant API as Medusa API
  participant ST as Stripe
  participant ORD as orders
  participant SUP as supplier
  participant CUS as customer email
  SF->>API: complete cart
  API->>ST: confirm payment (hosted fields)
  ST-->>API: webhook payment succeeded (verified)
  API->>ORD: order.placed
  ORD->>SUP: workflow: place supplier order (idempotency key = order ID)
  SUP-->>ORD: supplier order accepted / failed
  alt failed after retries
    ORD->>ORD: compensate: flag order, alert owner, optional refund proposal
  end
  SUP-->>ORD: tracking received (webhook or poll)
  ORD->>CUS: shipment notification
```

### Advertising optimisation

`advertising.metrics.synced` (scheduled) → `analytics` updates ROAS → `advertising` asks `ai` for an optimisation proposal → proposals that **reduce** spend or pause a campaign apply automatically within limits. Proposals that **increase** spend above the approved daily cap wait for owner approval. Every change is logged.

## 7. Shared versus storefront-specific data

| Shared across all storefronts | Specific to one storefront |
|---|---|
| Product master data, supplier mapping, inventory | Which products are offered (sales channel membership) |
| Research candidates, scores and decisions | Prices and promotions (price lists per channel/region) |
| AI runs, prompt versions, budgets | Copy, SEO text, images selection, translations |
| Orders and payments (tagged with the sales channel) | Domain, theme, navigation, legal pages, email templates |
| Customer records: stored once in the backend, but **scoped to one storefront** (decision 2026-11-26) | Ad accounts and campaigns, marketing schedules |
| Analytics base data | Storefront-level KPIs and reports |

## 8. Storefront isolation

All storefronts belong to one business, so isolation is **logical**, not multi-tenant SaaS isolation:

- Each storefront maps to exactly one Medusa **sales channel** and one **publishable API key**. The Store API only returns products, prices and carts for that channel.
- The storefront app resolves the domain to a storefront record. An unknown domain gets a 404, never a default store.
- Admin users see all storefronts. Integration keys (e.g. one ad account) are scoped to their storefront in the `advertising` module.
- Customer accounts: **separate per storefront** (decided 2026-11-26 on owner delegation). The same person registering in two stores gets two accounts, and a store never shows another store's customers or orders. The data model keeps a storefront reference on each customer, so linking accounts later stays possible. Medusa support for this is verification item V-11 in the stack evaluation.
- Tests: every storefront config gets an automated smoke test (home, product, cart) so one store's change cannot silently break another.

## 9. Failure handling

| Failure | Handling |
|---|---|
| External API timeout or 5xx | Workflow step retry with exponential backoff and jitter; per-adapter circuit breaker; after N failures the integration is paused in the ops panel and the owner is alerted |
| Partial multi-step operation (e.g. supplier order failed after payment) | Workflow compensation steps (Medusa workflows support compensation; training knowledge, V-1); the order is flagged for owner decision |
| Duplicate webhook or event | Idempotency by provider event ID / our event ID; raw webhooks stored before processing |
| AI output invalid | Schema validation; one retry with the validation error; then mark the item for human review; never publish unvalidated output |
| Budget exceeded (AI or ads) | Hard stop at the cap; the feature pauses; owner notified |
| Worker down | Jobs queue in Redis and run on restart; health check alerts; API keeps serving shoppers |
| Redis lost | Rebuild from Postgres; in-flight workflows may need a manual re-run, listed in the failed-workflow queue |
| VM or disk lost | Restore runbook: fresh VM → bootstrap script → restore latest `pg_dump` from R2 → redeploy (recovery target to be measured) |

## 10. Scaling strategy

1. **Cache first.** Cloudflare caches storefront pages and media; Medusa caching module on Redis.
2. **Batch AI work.** Nightly Batch API runs instead of per-request calls ([S1] in the stack evaluation: 50% discount).
3. **Separate API and worker processes** from day one so background load never slows checkout.
4. **Vertical, then horizontal.** When the free VM is outgrown, move the same containers to paid hosting with multiple API and storefront instances; the worker scales separately; Postgres moves to managed with read replicas for analytics.
5. **Extract services only on evidence** (criteria in section 1).

## 11. Security boundaries

```mermaid
flowchart LR
  subgraph Public
    SH[Shoppers]
    WH[Webhook senders]
  end
  subgraph Trusted_edge[Cloudflare]
    CF[TLS, CDN, firewall]
  end
  subgraph App[VM private network]
    SF[Storefront: publishable key only]
    API[API: Store + Admin + webhooks]
    WK[Worker: holds integration credentials]
    DB[(Postgres, Redis: no public port)]
  end
  subgraph Owner_zone[Owner]
    ADM[Admin UI: authenticated, MFA target]
  end
  SH --> CF --> SF
  WH --> CF --> API
  ADM --> CF --> API
  SF --> API
  API --> DB
  WK --> DB
```

- **Storefront** code and browsers hold only publishable keys; no secrets in client bundles.
- **Admin** requires an authenticated admin user; MFA is a launch requirement (V-7 in the stack evaluation).
- **Webhooks** are signature-verified and replay-protected.
- **Integration credentials** (supplier, ad platforms, Stripe secret key) are held only by the worker/API environment, later encrypted per storefront in the database; never logged, never sent to Claude.
- **AI agents at runtime** have no direct tool access to money-moving or customer-data operations. They return proposals; workflows validate and, above thresholds, request owner approval. Spending (ads, refunds, supplier orders above a limit) always has a cap and a kill switch.
- **Infrastructure**: SSH keys only, firewall restricting HTTP(S) to Cloudflare, Postgres/Redis bound to the private Docker network, unattended security updates.
- **Development**: agents work on branches, never on the default branch; secrets never in the repository (see `docs/security/security-baseline.md`).

## 12. Open points

- First markets are the Netherlands and Germany, in EUR, with EU VAT and GDPR from day one (decided 2026-11-26). Tax handling and the GDPR data-subject processes still need a design.
- AI budget is $0 until the first revenue, so research and evaluation need a rules/heuristics path that works without Claude.
- Which suppliers, marketplaces and ad platforms come first; each needs an adapter design and a credential-handling review.
- Approval thresholds (refund amount, daily ad spend, AI budget) need owner values.
- Recovery time and data-loss targets for the single-VM phase.

## Change log
- 2026-11-26 CEO (PROMPT-001 close): banner updated for D-010, D-013, D-016; no design change.
