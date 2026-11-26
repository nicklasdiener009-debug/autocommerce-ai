# Stack decision summary (for the owner)

Status: authoritative
Owner: CTO / Architect (AG-001-03)
Decision: approved by the owner on 2026-11-26 00:35 UTC (approvals card "Approve free Medusa stack"). Questions 1, 2, 4 and 5 decided on owner delegation the same day (see the stack evaluation §11).
Date: 2026-11-26 · Full detail: [technology-stack-evaluation.md](technology-stack-evaluation.md)

## The recommendation in plain language

Build AutoCommerce in **one language (TypeScript)** on **Medusa**, a free, open-source commerce engine. Medusa already handles products, prices, stock, carts, orders, payments, customers and an admin panel. All your niche stores run from **one storefront app** (Next.js). Each new store is a configuration entry, not a new copy of the code. Data lives in **PostgreSQL** with **Redis** next to it. Images and backups go to **Cloudflare R2**. Payments go through **Stripe**, and AI goes through **Claude**, behind one gate with spending limits.

Following your "only free options" rule, **infrastructure costs $0 per month**. Until the first store goes live, nothing is hosted: work runs on developer machines, Claude Code sessions and GitHub's free CI minutes. The first live store runs on **one free Oracle Cloud server** with Cloudflare's free plan in front.

## Real alternatives

| Alternative | One-line trade-off |
|---|---|
| Same software on paid managed hosting (Render, ≈ $37+/month) | More reliable and much less operations work, but not free. This is the planned upgrade once revenue justifies it |
| Shopify stores instead of Medusa | Most reliable and fastest to launch, but monthly fees per store and the strongest lock-in |
| Build our own commerce backend (NestJS) | Maximum control and no framework lock-in, but months of work rebuilding checkout before any AI feature |

## What is not free

- **Claude API calls at runtime.** There is no free tier. Example: scoring 1,000 product ideas costs about $10–20. AI features stay switched off until you set a budget.
- **Domain names**, about $10–15 per store per year (estimate).
- **Stripe fees** per sale, e.g. 1.5% + €0.25 for standard European cards. There is no monthly fee.

## What approval unlocks

A short verification spike (no product features) that installs and checks the stack. Then: monorepo setup, local development environment, stack-specific CI checks within the free minutes, and updated `CLAUDE.md` and engineering standards. Product features still need a later prompt.

## Questions and decisions (2026-11-26)

You approved the stack and Medusa and delegated the rest. The decisions: AI budget stays at $0 until the first store earns revenue. The first markets are the Netherlands and Germany, in EUR, with VAT and GDPR from day one. The first store may run on the free Oracle server with daily backups. Customer accounts are separate per store. The original questions were:

1. **AI budget:** keep AI off for now, or approve a monthly cap (e.g. $10–20)?
2. **Markets:** which countries and currencies do the first stores sell to?
3. **Medusa:** OK to build on this open-source framework rather than writing our own commerce core?
4. **Free server:** OK to run the first live store on a self-managed free Oracle server (no SLA, more upkeep) until revenue pays for managed hosting?
5. **Customer accounts:** one account across all stores, or each store fully separate?
