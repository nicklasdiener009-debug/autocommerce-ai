# AG-012-02 brief: price proposals, governed apply, history, rollback, alerts

Status: authoritative
Owner: CEO

Stage PROMPT-012 (owner prompt sections 57-60). Rules: [common](AG-0915-00-common-rules.md) and [wave 2 addendum](AG-0915-W2-common-addendum.md). Risk: high (customer prices). Reviewer: Opus. Checklist rows: P012-04..P012-07.

## Goal
Price changes happen only as reviewed, governed, reversible proposals written through PROMPT-007's store prices, with a full history and alerts when profitability drops.

## Contract
Sections 1-3, 2.5, 6.1 (`price.apply`, level 0), 7.1-7.3, 9.1, 11; [product-lifecycle.md](../../../../architecture/product-lifecycle.md) 7.2 (store prices are written only through the `store_launch` service; admin price-list writes are blocked). Use `src/lib/pricing` (`recommendPrice`, `productProfitability`) without changing it.

## Owned paths
`apps/backend/src/modules/pricing/` (models `price_proposal`, `price_history`, `pricing_alert`, `competitor_observation`), `apps/backend/src/workflows/pricing/`, `apps/backend/src/jobs/pricing-alerts.ts`, `apps/backend/src/api/admin/ac/pricing/`, `integration-tests/http/pricing.spec.ts`.

## Deliverables
1. Proposals from `recommendPrice` or an admin, with preview (old and new price, margin, reasons, label).
2. Apply: governance `price.apply` with params bound (variant, store, currency, expected current, new price), then write through the `store_launch` service with optimistic concurrency (the current price must equal the expected one, else 409 `price_changed`), append `price_history`, verify after write; existing orders keep their prices.
3. Rollback creates a new proposal to the previous price; never edits history.
4. Competitor data interface: an `unavailable` adapter by default; observations only from an authorised source, never scraped.
5. Experiments: design records only, status `design`, cannot run without an approved decision.
6. Alerts job: contribution margin under the rule minimum, missing cost data, stale exchange rate; writes alerts and exceptions only.
7. Tests: unit, module, HTTP (concurrency: two applies on one price, one wins).

## Out of scope
Changing `store_launch` (ask the lead if its service lacks a method), automatic price changes.
