# Supplier readiness (B174-05)

Status: working note (2026-12-19, repo head 7e2419c)
Owner: CEO

What must exist per launch supplier before it takes real orders, and what the owner provides. Nothing here is enabled today; a supplier without credentials is disabled, never half-enabled.

## What the code does today (verified by reading, not by a live run)
| Path | State | Source |
|---|---|---|
| Catalogue, stock and cost sync | Polling by the `supplier-sync-scheduler` job (every 5 minutes) for suppliers in status `active` or `failing`; no webhook (decided: polling is fine). CSV feed, JSON feed and REST API connectors. | `lib/supplier/connectors`, `lib/supplier/orchestrator/schedule.ts` |
| Credentials | Env vars `SUPPLIER_<ID>__<NAME>` (ID upper-case, hyphens as underscores), read at call time. A missing or empty one gives `auth_secret_missing` and the sync fails; nothing runs half-configured. A ref to another supplier's prefix is refused. | `lib/supplier/connectors/secrets.ts` |
| Order submission, cancel, tracking, return request, refund info | Defined by `SupplierOrderConnector` (`createOrder`, `cancelOrder`, `getFulfilments`, `getTracking`, `requestReturn`, `getRefundInfo`; polled, idempotent per key). **Only the simulation connector exists.** In production (and a misconfigured environment) the registry is empty (`NO_CONNECTORS`), so no supplier order can be placed. | `lib/supplier-orders/types.ts`, `registry.ts` |
| Return address | No supplier return-address config field exists in the supplier registry or the connector contract; `requestReturn` is connector-defined. | grep `return_address` finds nothing |

## Owner must provide, per launch supplier
1. A chosen supplier and its documented feed or API (not named anywhere in the repo yet: the supplier ID is unknown, so the exact variable names below use the placeholder `<ID>`).
2. Credentials as server env vars: `SUPPLIER_<ID>__API_KEY` (api key header or bearer) or `SUPPLIER_<ID>__USERNAME` plus `SUPPLIER_<ID>__PASSWORD` (basic). The names after `__` are free (the supplier config's `secret_ref`/`username_ref` points at them); these are the recommended ones.
3. Hosts allow-listed in `SUPPLIER_API_HOSTS` or `SUPPLIER_FEED_HOSTS` (https only).
4. The supplier's return address and returns terms, once a real order connector is built (open gap, needs a brief).

## Gaps (for the lead)
- No real order connector: order submission, cancel, tracking and returns are only proven against the simulation connector. A live supplier needs a connector brief after the owner picks one.
- No return-address field.
- The supplier-order fixture jest specs were not run in this session (no installed dependencies); this brief changed only preflight and docs.

## Preflight
`python3 -I scripts/ops/preflight.py ENV_FILE --suppliers acme-launch,other` prints per supplier variable `OK` or `WARN` (empty, short or placeholder value) and one `WARN` per expected supplier with no `SUPPLIER_<ID>__*` variable at all. It never returns BLOCK for suppliers and never prints a value.
