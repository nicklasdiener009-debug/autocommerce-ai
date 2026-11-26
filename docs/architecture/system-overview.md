# System overview

Status: proposed
Owner: CTO / Architect (AG-001-03)
Topic: system-overview
Prompt: PROMPT-001 §10 · Task: T-001-03 · Date: 2026-11-26

This page is the short entry point to the intended architecture of AutoCommerce AI. It separates what is confirmed from what is only proposed. **No product functionality exists yet.** As of 2026-11-26 the repository holds only foundation documents.

Detail: [technology-stack-evaluation.md](technology-stack-evaluation.md) · [initial-system-blueprint.md](initial-system-blueprint.md) · [repository-structure.md](repository-structure.md) · [ADR-0001](adr/ADR-0001-technology-stack.md) · [ADR-0002](adr/ADR-0002-architecture-style.md) · [owner decision summary](stack-decision-summary.md)

## 1. Confirmed requirements

Confirmed by the owner in PROMPT-001 §7.1:

- Multiple specialised storefronts on **one shared backend**; new storefronts and integrations must not duplicate the backend.
- Central product and catalogue management.
- Automated product research and evaluation, AI-assisted product selection, automated content generation.
- Organic marketing workflows, paid advertising integrations, campaign measurement and optimisation.
- Order and fulfilment workflows, supplier and marketplace integrations, customer and order management.
- Analytics and reporting, automated testing and monitoring, growth in scale over time.

Confirmed constraints:

- **Only free options** (owner rule, 2026-11-26): defaults must have $0 recurring cost; paid services appear only as later scaling options.
- Repository stays **private on GitHub Free**, with protection by process rule: merges via PR only (owner, or the CEO under D-019), agents never push to the default branch (owner decision P1-01, 2026-11-26; merge permission D-019).
- Anthropic Claude is the available AI provider; development is done by Claude Code agents under the PROMPT-000 organisation.

## 2. Proposed architecture

Stack and architecture style approved by the owner on 2026-11-26; **not implemented**. Details of the blueprint remain proposals:

- **Modular monolith** on **Medusa v2** (TypeScript, Node.js), running as an API server and a worker ([ADR-0002](adr/ADR-0002-architecture-style.md)).
- **One multi-tenant Next.js storefront app**; each store is a sales channel plus a configuration record.
- **PostgreSQL** as the single source of truth, **Redis** for events, workflow state and cache, **Cloudflare R2** for media and backups.
- **AI gateway module** in front of the Claude API with budgets, logging and kill switches; money-moving actions always pass through validation and approval rules.
- **Hosting**: nothing hosted until the first live store; then one Oracle Cloud Always Free VM with Docker Compose behind Cloudflare Free.
- **CI** on GitHub Actions within the free private-repo quota.

```mermaid
flowchart LR
  SH[Shoppers] --> SF[Storefront app<br/>all stores]
  SF --> BE[Shared backend<br/>Medusa modular monolith]
  OW[Owner] --> AD[Admin UI] --> BE
  BE --> DB[(Postgres + Redis)]
  BE --> EXT[Stripe, suppliers, ad platforms, Claude API]
```

## 3. Owner decisions (approved and open)

| Decision | Where | Status |
|---|---|---|
| Technology stack | [ADR-0001](adr/ADR-0001-technology-stack.md) | **Approved 2026-11-26** |
| Architecture style (modular monolith) | [ADR-0002](adr/ADR-0002-architecture-style.md) | **Approved 2026-11-26** |
| AI usage budget (runtime Claude API cannot be free) | [stack evaluation §11](technology-stack-evaluation.md#11-questions-for-the-owner) | Decided: $0 until first revenue |
| Target markets and currency | [stack evaluation §11](technology-stack-evaluation.md#11-questions-for-the-owner) | Decided: NL + DE, EUR |
| Customer accounts shared or per storefront | [blueprint §8](initial-system-blueprint.md#8-storefront-isolation) | Decided: separate per store |
| Free self-managed VM for the first live store | [stack evaluation §6](technology-stack-evaluation.md#6-cost-under-the-free-only-rule) | Decided: yes, with daily R2 backups |

## 4. Future capabilities

Documented for planning only and **not built in PROMPT-001**: product research engine, scoring, AI selection, content generation, storefront provisioning, supplier integrations, order and fulfilment automation, marketing automation, ad campaign management and optimisation, analytics dashboards, vector search (only if a feature needs it), service extraction, paid managed hosting.

## 5. Out of scope for PROMPT-001

From PROMPT-001 §18: any product functionality, scraping, scoring algorithms, storefront interfaces, supplier integrations, order or fulfilment automation, advertising campaigns, marketing automation, customer-facing features, production databases with live data, live payment processing, production deployments and automated financial transactions.

## 6. First shopping journey (PROMPT-002)

The backend part of the first guest shopping journey is implemented in `apps/backend` against the contract [first-shopping-journey.md](first-shopping-journey.md) (business rules: [market-and-checkout-rules.md](market-and-checkout-rules.md)). It runs in Stripe TEST mode only, with synthetic demo products. In short:

- Standard Medusa for catalogue, regions (Nederland, Deutschland, EUR), carts, payment collections and orders; a seed script creates the demo store.
- Custom pieces, all listed in contract section 9: the `stripe-checkout` payment provider (Stripe-hosted Checkout), the `order_access` module (opaque `order_ref`, hashed access token, processed Stripe event IDs), the checkout start route, the token-guarded order status route, and store-API hardening middlewares.
- Payment truth comes only from signature-verified Stripe webhooks; Medusa's `processPaymentWorkflow` completes the cart into an order.

How to run it locally: [local-development.md](../engineering/local-development.md#first-shopping-journey-backend-prompt-002).

## Change log
- 2026-11-26 CEO: merge rule wording updated for D-019.
- 2026-11-26 PROMPT-002 AG-002-01: section 6 (first shopping journey backend); added the missing change-log heading.
