# Supplier order adapter contract

Status: Draft (B174-08)
Owner: backend

What a live supplier adapter must provide. The code contract is `SupplierOrderConnector` in `apps/backend/src/lib/supplier-orders/types.ts` (frozen v1, [commerce-operations.md](commerce-operations.md) 4.3). The shared test suite is `__tests__/connector-contract.ts`. Catalogue and stock sync use the separate feed connectors ([supplier-connectors.md](supplier-connectors.md), [supplier-pipeline.md](supplier-pipeline.md)).

## 1. Interface

| Need | Method / path | Rules |
|---|---|---|
| Catalogue feed | feed connector (`csv-feed`, `json-feed`, `rest-api`) | Pull only, via the safe HTTP client; mapping in supplier config. |
| Stock and price sync | same feed connectors, orchestrator schedule | Read-only; a price or stock change never edits an open order. |
| Order submit | `createOrder(req, {idempotency_key, timeout_ms})` | Key sent as the supplier's own reference field. One send per key, never auto-resent after `maybe_sent`. Address resolved at send time by the adapter, never stored in connector state. |
| Lookup | `getOrder({external_order_ref \| idempotency_key})` | By key only if the supplier supports it (`find_by_idempotency_key`); otherwise false and timeouts need a human or later sync. |
| Cancel | `cancelOrder` idempotent per order ref | `cancelled` / `refused` / `unknown`; `refunded_minor` only when the supplier states it. |
| Shipment and tracking | `getFulfilments`, `getTracking` (polling) | Poll with backoff; tracking URLs are checked against the carrier allow-list by the caller. |
| Returns / RMA | `requestReturn`, `getRefundInfo` | Capability flag false if the API has none; the caller falls back to the manual path. |

## 2. Error classes

`SupplierOrderError.outcome`: `definitely_not_sent` (safe to retry), `maybe_sent` (timeout, reset, 429, 5xx after send: never auto-resend), `rejected` (supplier said no, incl. 401/403), `invalid_response` (schema failure; for create treated as `maybe_sent`). Unsupported methods throw `capability_unsupported`.

## 3. Timeouts and limits

Default 15 s per read, `timeout_ms` from the caller on create. Responses capped at 1 MB and validated with the zod schemas in `schemas.ts` before use. No redirects followed, no URL from a payload ever requested. Host must pass `checkTarget` (https, port 443, `SUPPLIER_API_HOSTS` plus the supplier's own host). Governance gate, budget checks and the idempotency key derivation stay in the caller (order-ops), not in adapters.

## 4. BigBuy adapter (B174-08) status

`lib/supplier-orders/bigbuy.ts`, disabled unless `BIGBUY_ENABLED=1`, `BIGBUY_API_BASE_URL` and `BIGBUY_API_TOKEN` are set, and not registered by any default wiring. All endpoint paths and field names are UNVERIFIED: the BigBuy developer docs host was not reachable from the build sandbox, so fixtures are synthetic. Capabilities: create, get, fulfilments, tracking. Not supported: lookup by key, cancel, returns, refund info (none confirmed). Production still needs a POST-capable pinned-DNS transport (the safe HTTP client is GET only).
