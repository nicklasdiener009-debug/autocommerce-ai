# AG-014-01 brief: store registry, provisioning, isolation tests, localisation, regional routing

Status: authoritative
Owner: CEO

Stage PROMPT-014 (owner prompt sections 76-79, 82-84). Rules: [common](AG-0915-00-common-rules.md) and [wave 2 addendum](AG-0915-W2-common-addendum.md). Risk: high (isolation). Reviewer: Opus plus security. Checklist rows: P014-03..P014-09.

## Goal
Adding a store is a reproducible, previewed, governed workflow on top of PROMPT-007's `store_profile`, and one store can never see or change another store's data.

## Contract
Sections 1-3, 2.3 (store key), 6.1 (`store.activate`, `market.activate`), 9.1 (use `src/lib/markets` and `src/lib/currency`; do not change them), 9.2, 11; [product-lifecycle.md](../../../../architecture/product-lifecycle.md) 7.2 (`store_launch` owns `store_profile`; extend, never duplicate).

## Owned paths
`apps/backend/src/modules/store-registry/` (model `store_registry_entry` linked to `store_profile`, `localisation_status`), `apps/backend/src/workflows/store-registry/`, `apps/backend/src/lib/store-registry/`, `apps/backend/src/api/admin/ac/stores/`, `integration-tests/http/store-registry.spec.ts`, `integration-tests/http/store-isolation.spec.ts`.

## Deliverables
1. Registry entry per 9.2 (brand, niche, status draft | staging | active | paused | archived, markets, languages, currencies, policy refs); no second store table.
2. Provisioning workflow: input spec → preview (what will be created: sales channel, publishable key, store profile, region links) → validation → create in `draft`/`staging`; `active` only through governance; pause and recovery.
3. Storefront configuration per store (theme tokens, locales, legal page refs) served without leaking other stores' settings.
4. Cross-store isolation HTTP spec: for orders, supplier orders, exceptions, ledger, support cases, campaigns (when present), governance reservations, store B's ids return 404 under store A, and lists never include B's rows.
5. Localisation status per product and locale (missing, machine draft, reviewed); no auto-publish of unreviewed text.
6. Regional supplier routing input: per-market supplier eligibility passed into `src/lib/order-ops/routing.ts` inputs (no change to routing itself); cross-store reporting with comparability rules (same currency or converted with labelled rate).
7. Tests: unit, module, HTTP.

## Out of scope
Changing `store_launch` (ask the lead), domains and DNS, production activation.
