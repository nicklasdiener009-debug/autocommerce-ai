# Agent brief: AG-004-05 (Inventory and pricing: stock and supplier cost synchronisation)

Status: authoritative
Owner: CEO

Prompt: PROMPT-004 Parts 6, 7 · Model: deeper reasoning for ordering, stale data and cost alerts · Permission: C1 in a thread · Rules: [AG-004-00](AG-004-00-common-rules.md)

## Objective
Stock-only and cost-only synchronisation per contract sections 8 and 9, implementing `StockSync` and `CostSync` from `contract.ts`. Checklist rows K-01..K-10 and P-01..P-09.

## Task
1. Module `supplier_offer` (`src/modules/supplier-offer/`): `supplier_offer`, `supplier_cost_history`, `supplier_price_alert`. Migration; register in `medusa-config.ts`.
2. `src/lib/supplier/sync/stock.ts`: `applyStock` with ordering modes, idempotency, stale detection (`markStale`), incremental and full reconciliation, the safety table of section 8, Medusa inventory levels via standard workflows at the configured import stock location for linked variants only (lookup through the `supplier_catalogue` service of AG-004-04; until merged, use a small interface and fakes). Never writes content, translations, images, selling prices or publication.
3. `src/lib/supplier/sync/cost.ts`: `applyCosts` storing cost separately from selling prices, history only on change (basis-point change as integer), alerts of section 9 with configurable threshold, pending review for suspicious changes, acknowledge `accept`/`reject` service method used by AG-004-06's admin route, `markStale`.
4. Tests: PROMPT-004 11.3 stock and price cases; property tests: order-independence with sequences/timestamps, idempotency (twice = once), stale never changes state, cost money never float; integration: stock-only run leaves product title, description, translations, images and price set byte-identical; cost run leaves the Medusa price set unchanged; failed feed changes nothing.

## Allowed paths
`apps/backend/src/modules/supplier-offer/**`, `apps/backend/src/lib/supplier/sync/**`, `apps/backend/integration-tests/http/supplier-stock-cost.spec.ts`, one entry in `medusa-config.ts`.
