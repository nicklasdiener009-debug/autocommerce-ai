# AG-009-01 brief: supplier orders, routing and submission safety

Status: authoritative
Owner: CEO

Stage PROMPT-009 (owner prompt sections 15-19, 26, 105). Common rules: [AG-0915-00-common-rules.md](AG-0915-00-common-rules.md). Risk: high (money, duplicate purchases). Reviewer: independent Opus review plus test-reviewer. Checklist rows: P009-01, P009-03..P009-10, P009-21.

## Goal
The backend can turn a paid order's lines into supplier orders, route each line to an eligible supplier without substitution, submit to a supplier connector exactly once even under retries, timeouts and concurrent workers, and record shipments and tracking as evidence, all against a contract-tested simulation connector.

## Contract
[commerce-operations.md](../../../../architecture/commerce-operations.md) v1.1 sections 1-3, 4.1-4.6, 6.1, 6.6 (action `supplier_order.submit`, `supplier_order.cancel`), 11. Frozen types in `src/lib/ops/`.

## Owned paths
`apps/backend/src/lib/order-ops/` (`states.ts`, `routing.ts`, tests), `apps/backend/src/lib/supplier-orders/` (connector types, error class, zod schemas, `carriers.ts` allow-list, `simulation.ts`, `__tests__/connector-contract.ts`), `apps/backend/src/modules/supplier-order/` (models, migration, service), `apps/backend/src/api/admin/ac/supplier-orders/`, `apps/backend/src/workflows/supplier-orders/`, `apps/backend/integration-tests/http/supplier-orders.spec.ts`, plus your wiring commit.

## Deliverables
1. State machines exactly as 4.1, including return and refund tables (pure; storage for those comes in AG-009-03). Property test: random transition sequences never reach a state outside the table; terminal states have no exits.
2. `routeOrder` exactly as 4.2, deterministic. Property tests: never routes to an ineligible offer, never changes variant or quantity, same input gives same output, any blocked line blocks the order.
3. Connector framework as 4.3 and the scriptable simulation connector (all eight scenarios). The shared contract suite runs against the simulation connector.
4. Module `supplier_order` with the models in 4.4 and 4.5, one migration set, and a service that: creates supplier orders from a routing result (idempotent per order and supplier); claims a submission atomically (prove with a test that starts 20 concurrent claim attempts and exactly one wins); sends only with an `allow` `Authorization` obtained by a workflow step (4.4 Governance) and records denials; enforces the payment precondition and crash safety in 4.4 (test: a worker killed after `sent` never causes a second send); maps outcomes to states as 4.4; reconciles uncertain submissions; records shipments, shipment items and status events; validates tracking URLs against the allow-list; exposes one traceability read (order → supplier orders → items → submissions → shipments → status events). Workflow steps resolve governance with `resolveGovernance(container)` and exceptions via `EXCEPTION_PORT_KEY` (fallback: record in the supplier order and fail closed); an integration test with a fake port registered proves the bound port is really used.
5. Business events from 4.4 emitted after commit with `assertEventSafe`.
6. Admin routes under `/admin/ac/supplier-orders`: list and read (with store filter), traceability read, create from routing for an order (admin user), submit (admin user; goes through governance), reconcile uncertain (admin user), record shipment status (admin user; source `admin`). Store scope enforced in queries; a test proves store B cannot read or change store A's supplier order.
7. Tests: unit (pure), module integration (storage, concurrency, idempotency, uncertain outcome, partial shipments), HTTP spec for routes including API-key 403.

## Out of scope
Creating `order_ops` records from Medusa orders, subscribers and workflows (AG-009-04), notifications, refunds, returns storage, real suppliers.

## Base
Branch `task/AG-009-01-supplier-orders` from `claude/prompt-009-015-phase-zero` (head named in the lead's message).
