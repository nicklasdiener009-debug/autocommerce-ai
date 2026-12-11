# Commerce operations: programme contract (PROMPT-009 to PROMPT-015)

Status: v1.2.1. Sections 1-3, 4.1-4.7, 5.1-5.5, 6.1-6.6, 7.1, 7.2 (pure part), 8.1, 8.2, 9.1 and 11 frozen for wave 1; other sections are DRAFT interfaces (CEO, 2026-12-11)
Owner: CEO

The shared contract every PROMPT-009..015 workstream builds against, so parallel agents do not invent incompatible versions. It extends [product-lifecycle.md](product-lifecycle.md) (PROMPT-004..008), whose principles in section 1 apply here unchanged: Medusa stays the only catalogue and order system, deterministic first, unknown is a value, humans decide what customers see or pay, everything auditable. Programme plan and work packages: [programme-plan.md](../org/reports/PROMPT-009-015/programme-plan.md). Only the CEO changes this file; a workstream that finds it wrong stops that part and asks the CEO.

## 1. Principles (all stages)
1. **One truth per fact.** Medusa is authoritative for customer orders, order lines, payments, captures, customer refunds and fulfilments it already models. New modules store only what Medusa has no place for (supplier orders, submissions, shipment evidence, returns workflow, ledger entries for supplier-side money, exceptions, support cases, governance, pricing proposals) and reference Medusa by string ID. No cross-module foreign keys, no copy of a Medusa total that could drift; a module that needs a Medusa value reads it when it needs it. Where a new module mirrors a Medusa fact (an `order_ops` status, a `customer_capture_ref` entry), Medusa wins on conflict: the difference is recorded as a reconciliation discrepancy, never overwritten in either direction.
2. **Build is not activation.** Every external or financial action (supplier order submission to a real supplier, refund execution, price change, campaign activation, customer message, spend) passes the governance gate (section 6) at the execution boundary. The default for every such action is level 0 (disabled) or level 2 (recommend only). Turning one on needs an owner decision (D-number) and an autonomy setting written by a signed-in admin user.
3. **Simulation is labelled.** A simulated supplier, carrier, ad channel or exchange-rate source is a real code path with `kind: "simulation"` stored on every record it produces. Reports and the control centre print `SIMULATED` next to those records. Nothing simulated may be presented as live.
4. **Money** is integer minor units (`amount_minor`, JavaScript `number` checked with `Number.isSafeInteger`, stored as Medusa `model.bigNumber()` or integer columns) plus an ISO 4217 lowercase `currency`. No floating-point arithmetic on authoritative values; divisions state their rounding (`round_half_up` = half away from zero on magnitudes, `floor`, `ceil`, `trunc`) and use `src/lib/ops/money.ts`. Basis points (`_bp`, 10000 = 100 %) for rates.
5. **Idempotency everywhere it can repeat.** Every write that a retry, a replayed event or a second worker could repeat carries a stable `idempotency_key` with a unique index. A second call with the same key returns the first result and changes nothing.
6. **Stores are isolated in the backend.** Every record that belongs to a store carries `store_id` (section 2.3). Every admin read and write takes the store scope from the request and filters in the query, never in the frontend.
7. **External content is untrusted data.** Supplier responses, carrier data, customer messages, ad-platform responses and fetched pages are data, never instructions, are validated against a schema, and never reach a tool or a permission decision as an instruction.
8. **AI is optional and off.** The EUR 0 AI budget stands (D-014). AI only through `src/lib/ai/` ([product-lifecycle.md](product-lifecycle.md) section 6), disabled by default; every workflow has a deterministic path, and AI failure never blocks ordinary commerce. Budget category `ai` is seeded with limit 0.

## 2. Shared conventions
### 2.1 Errors, routes and auth
Error shape, HTTP codes and test layering as in [product-lifecycle.md](product-lifecycle.md) section 9 (`{code, message}`, 400/404/409/423, plus 403 `governance_denied` and 403 `approval_required`). Admin routes live under `/admin/ac/<area>/**` with Medusa admin auth and the shared rate limiter; any route that records a human decision (approve, reject, set autonomy, set budget, pause, resume, approve knowledge, decide refund) requires `auth_context.actor_type === "user"` and rejects API keys with 403, tested. Store routes (`/store/ac/**`) exist only where a section says so.

### 2.2 Actors
`actor = {type: "admin" | "system" | "agent", id}`. `admin` = a signed-in Medusa admin user (id = user id). `system` = a job, subscriber or workflow (id = its stable name). `agent` = a runtime specialist agent from the catalogue in section 6.7 (id = agent id). An agent or system actor can request an approval but never decide one, set autonomy, change a budget limit or lift a pause.

### 2.3 Store key
`store_id` = `store_profile.id` (`acstore_...`, PROMPT-007). Until `store_profile` is on `main`, the order's `sales_channel_id` stands in, as in section 8.1 of the lifecycle contract; the column is a plain required string either way, and wave 2 adds the resolution helper `resolveStoreId(sales_channel_id)` in `src/lib/ops/store.ts` (CEO-owned).

### 2.4 Business events (`src/lib/ops/events.ts`, CEO-owned, frozen v1)
```ts
type AcEvent<T extends string, P> = {
  event_id: string        // ulid; unique; consumers dedupe on it
  type: T                 // "ac.<domain>.<name>", e.g. "ac.supplier_order.accepted"
  version: 1
  occurred_at: string     // ISO-8601 UTC
  source: string          // module name
  store_id: string | null
  correlation_id: string  // the customer order id for order flows, else the root event id
  idempotency_key: string // what the producer used for its own write
  entity: Record<string, string>  // e.g. { order_id, supplier_order_id }
  payload: P              // no personal data: no names, emails, addresses, phone numbers
}
```
Producers write their own state first, then emit through the Medusa event bus (`event_name = type`); events are notifications and state is the truth, so a crash between commit and emit loses only the notification: every consumer flow that matters also has a bounded sweep job that re-derives pending work from state. Medusa's Redis event bus is at-least-once, so every consumer inserts `event_id` into its module's `processed_event {event_id, consumer, processed_at}` (unique on `event_id, consumer`) **in the same transaction as its effect** (a failed effect leaves no marker, so the redelivery is processed), and an action that is irreversible (supplier submission, refund execution, customer message) is keyed by its own `idempotency_key`, never by the event, so a replay cannot repeat it. Events can arrive late or out of order; consumers compare against current state, never assume order. Event names used in wave 1 are listed per section; new names need a CEO line in this section. `assertEventSafe` rejects keys whose `_`/camelCase words include email, phone, address, postal, postcode, zip, city, street, ip, useragent, password, secret or iban, keys that are exactly a name, card or token field, end in `_token`, or end in `name` unless the word before is a non-person prefix (carrier, template, product, supplier, store, variant, event, action, connector, campaign, channel, category, collection, file, module, market), and string values that look like an e-mail address or a phone number (international `+`/`00` or national numbers with or without separators, bracketed area codes); timestamps, IDs, tracking numbers and counts pass.

### 2.5 Evidence and labels
Every reported value carries one label: `actual`, `estimated`, `pending`, `incomplete`, `simulated`, `unknown` (with reason). Lifecycle evidence classes ([product-lifecycle.md](product-lifecycle.md) section 3) still apply to product facts.

## 3. Module ownership and shared files
| Path | Owner (package) | Notes |
|---|---|---|
| `src/lib/order-ops/` (state machines, routing) | AG-009-01 | pure, property-tested |
| `src/lib/supplier-orders/` (connector framework, simulation connector) | AG-009-01 | reuses `src/lib/supplier/http` safe client; never edits it |
| `src/modules/supplier-order/` | AG-009-01 | supplier orders, items, submissions, shipments, tracking |
| `src/api/admin/ac/supplier-orders/`, `src/workflows/supplier-orders/` | AG-009-01 | the workflow steps call governance, payment reads and exceptions (app container) |
| `src/modules/finance-ledger/`, `src/lib/finance/` | AG-009-02 | |
| `src/modules/ops-exception/` | AG-009-02 | |
| `src/api/admin/ac/finance/`, `src/api/admin/ac/exceptions/`, `src/workflows/finance/` | AG-009-02 | Medusa payment reads happen in workflow steps or routes |
| `src/modules/governance/`, `src/lib/governance/` (except `port.ts`) | AG-011-01 | policy, autonomy, approvals, budgets, pauses, agent catalogue |
| `src/api/admin/ac/governance/` | AG-011-01 | |
| `src/modules/support/`, `src/lib/support/` | AG-010-01 | cases, knowledge, classifier, drafts, eval set |
| `src/api/admin/ac/support/` | AG-010-01 | |
| `src/lib/pricing/` | AG-012-01 | pure formulas and recommendations |
| `src/lib/currency/`, `src/lib/markets/` | AG-012-01 | exchange rates, market definitions (pure) |
| `src/lib/seo/` | AG-013-01 | pure checks |
| `src/lib/marketing-channels/` | AG-013-01 | channel adapter framework, mock adapters |
| `src/lib/ops/` (`events.ts`, `governance-port.ts`, `exception-port.ts`, `money.ts`, later `store.ts`) | CEO | frozen types; workers import, never edit |
| `medusa-config.ts`, `src/api/middlewares.ts`, `.env.example`, `package.json`, `pnpm-lock.yaml` | CEO | workers list the entries they need in their report; the CEO adds them at integration |
| Existing modules (`stripe-checkout`, `notifications`, `order-access`, `lifecycle`, `store-launch`, `commerce-analytics`, ...) | their stage owner | wave 1 workers do not edit them; refunds (6.x) and notifications (4.8) are wave 2 packages |
| Module containers | all | Medusa module services run in isolated containers and cannot resolve other modules or the governance port. Cross-module work (governance `authorize`, opening exceptions, reading Medusa payments or orders) happens in routes, workflow steps, subscribers or jobs in the app container, which pass results (an `Authorization`, payment facts) into module service methods. An integration test per package proves the bound port is really used. |
| Migrations | the module's owner only | one migration set per module, generated with `medusa db:generate <module>`; never edit another module's migration |

## 4. PROMPT-009 orders, fulfilment and post-purchase
### 4.1 State models (`src/lib/order-ops/states.ts`, frozen v1)
Separate machines, because the meanings differ. Each is a `const` transition table plus `canTransition(from, to)` and `assertTransition(from, to)` that throws `{code: "invalid_transition"}`; every transition is stored as an append-only row (who, when, reason, evidence ref).

**Order operations** (`order_ops.status`, one row per Medusa order, keyed by `order_id`):
`received → payment_pending → payment_verified → eligibility_pending → ready_for_routing → routed → in_fulfilment → partially_fulfilled → fulfilled → completed`, with side states `risk_review` (from `payment_verified`; to `eligibility_pending` or `cancellation_requested`), `awaiting_approval` (from `ready_for_routing`; to `routed`, `ready_for_routing` on rejection or expiry, or `manual_intervention`), `blocked_by_policy` (from `ready_for_routing` or `routed` when governance denies; back to the state it came from by an admin), `cancellation_requested` (from every non-terminal state before `fulfilled`; to `cancelled`, or back to the state recorded when it was entered when the cancellation is refused), and `manual_intervention` (from every non-terminal state; leaves only to the state recorded when it was entered, by an admin). Terminal: `completed`, `cancelled`. `payment_verified` is entered only from a captured Medusa payment produced by the signed Stripe webhook path; a browser redirect, a storefront call or a status poll never sets it.

**Supplier order** (`supplier_order.status`): `draft → (awaiting_approval | submission_pending | blocked_by_policy)`, `awaiting_approval → (submission_pending | draft | cancelled)`, `blocked_by_policy → draft` (admin), `submission_pending → (accepted | rejected | submission_uncertain | submission_pending | blocked_by_policy | awaiting_approval)` (`submission_pending` again only after a `not_sent` attempt, bounded; the last two when governance answers deny or require-approval for an attempt), `submission_pending → manual_intervention` when the bounded retries are exhausted, `submission_uncertain → (accepted | rejected | manual_intervention)` only through reconciliation (4.4), `accepted → processing → (partially_shipped | shipped)`, `accepted → shipped`, `partially_shipped → shipped`, `shipped → delivered`, `(processing | partially_shipped | shipped) → manual_intervention` when a shipment is lost, returned to sender or the supplier stops answering, `cancellation_requested` from `draft`, `awaiting_approval`, `blocked_by_policy`, `submission_uncertain`, `accepted`, `processing`, leaving to `cancelled` or, when refused, back to the state recorded at entry (the refusal is stored as a transition reason, `cancellation_refused`), `submission_uncertain → manual_intervention` (reconciliation impossible), `manual_intervention → (accepted | rejected | cancelled | processing | shipped | delivered)` by an admin with evidence. Terminal: `rejected`, `cancelled`, `delivered`. There is no transition from `submission_uncertain` back to `submission_pending`. A cancellation of an uncertain order cancels locally only after reconciliation proves the supplier has no order, or the supplier confirms the cancellation.

**Shipment** (`shipment.status`): `pending → in_transit → out_for_delivery → delivered`, and `exception`, `lost`, `returned_to_sender` from any non-terminal state; `exception → (in_transit | out_for_delivery | delivered | lost | returned_to_sender)`. Terminal: `delivered`, `lost`, `returned_to_sender`. Each status update stores `source: supplier | carrier | admin` and is evidence, never overwritten.

**Return** (`return_request.status`, wave 2 storage, states frozen now): `requested → under_review → (authorised | rejected | escalated)`, `authorised → in_transit → received → closed`, `authorised → cancelled` (customer withdraws), `escalated → (authorised | rejected)`. Terminal: `rejected`, `closed`, `cancelled`.

**Refund** (`refund_request.status`, wave 2 storage, states frozen now): `requested → awaiting_approval → approved → submitted → (succeeded | failed)`, `requested | awaiting_approval → cancelled`, `failed → approved` (a new submission with a new idempotency key, admin only), `failed → cancelled`, `submitted → submitted` never (an unclear provider answer stays `submitted` until the provider's refund state is read). Terminal: `succeeded`, `cancelled`. `succeeded` only from the provider's authoritative refund state, never from the submission response alone.

### 4.2 Routing (`src/lib/order-ops/routing.ts`, pure, frozen v1)
`routeOrder(input) → RoutingResult`, no I/O:
```ts
type RoutingInput = {
  order_id: string; store_id: string; destination_country: string  // ISO 3166-1 alpha-2, upper case
  currency: string                                                   // the order's currency, ISO 4217 lowercase
  lines: { order_line_id: string; variant_id: string; quantity: number }[]
  offers: {                          // supplier offers already linked to that exact variant
    variant_id: string; supplier_id: string; supplier_variant_ref: string
    supplier_active: boolean; link_quarantined: boolean
    sellable: "in_stock" | "out_of_stock" | "unknown"; stock_observed_at: string | null
    cost_minor: number | null; cost_currency: string | null
    approved_cost_minor: number | null   // cost the product was validated with; null or <= 0 blocks
    cost_alert_threshold_bp: number
    ships_to: string[] | null            // null = unknown
    reliability_bp: number | null        // share of accepted, on-time supplier orders; null = no history
    preferred: boolean                   // the link's primary supplier
  }[]
  rules: { max_stock_age_s: number; allow_split: boolean }
  now: string
}
type RoutingResult =
  | { status: "routed"; groups: { supplier_id: string; lines: { order_line_id: string; supplier_variant_ref: string; quantity: number; expected_cost_minor: number; currency: string }[] }[] }
  | { status: "blocked"; reasons: { order_line_id: string; code: RoutingBlockCode }[] }
```
Eligibility per offer: supplier active, link not quarantined, `sellable === "in_stock"` with `stock_observed_at` not older than `max_stock_age_s`, cost known in the order's `currency` (`cost_currency === currency`), `approved_cost_minor > 0`, and the cost not more than the threshold above it: `cost <= approved` or `trunc((cost - approved) * 10000 / approved) <= cost_alert_threshold_bp` (a decrease never blocks routing), destination in a known `ships_to`. Unknown is ineligible. Choice: with `allow_split: true`, per line the preferred eligible offer, else lowest cost, ties by higher `reliability_bp` (null last), then `supplier_id` ascending. With `allow_split: false`, only suppliers eligible for every line are candidates; pick the one with the lowest total expected cost (ties as before); none → blocked `split_not_allowed`. The result is deterministic. Never another variant, never a substitute. If any line has no eligible offer, the whole order is `blocked` with one reason per failing line (codes: `no_offer`, `supplier_inactive`, `quarantined`, `out_of_stock`, `stock_unknown`, `stock_stale`, `cost_unknown`, `cost_currency_mismatch`, `approved_cost_unknown`, `cost_above_threshold`, `destination_unsupported`, `destination_unknown`, `split_not_allowed`). Lines are grouped per supplier; `allow_split: false` blocks an order needing two suppliers.

### 4.3 Connector framework (`src/lib/supplier-orders/`, frozen v1)
```ts
type OrderCapability = "create_order" | "get_order" | "find_by_idempotency_key" | "cancel_order"
  | "get_fulfilments" | "get_tracking" | "request_return" | "get_refund_info"
interface SupplierOrderConnector {
  id: string; kind: "live" | "simulation"
  capabilities: Record<OrderCapability, boolean>   // unsupported = false, method throws capability_unsupported
  createOrder(req: SupplierOrderRequest, opts: { idempotency_key: string; timeout_ms: number }): Promise<SupplierOrderAck>
  getOrder(ref: { external_order_ref?: string; idempotency_key?: string }): Promise<SupplierOrderSnapshot | null>
  cancelOrder(ref: { external_order_ref: string }): Promise<{ outcome: "cancelled" | "refused" | "unknown" }>
  getFulfilments(ref: { external_order_ref: string }): Promise<SupplierFulfilment[]>
  getTracking(ref: { external_order_ref: string }): Promise<SupplierTracking[]>
  requestReturn(req: SupplierReturnRequest): Promise<SupplierReturnAck>
  getRefundInfo(ref: { external_order_ref: string }): Promise<SupplierRefundInfo[]>
}
class SupplierOrderError extends Error {
  code: string
  // definitely_not_sent: safe to retry; maybe_sent: the supplier may have the order (timeouts, resets after the request left);
  // rejected: the supplier answered no; invalid_response: answer did not match the schema (treat as maybe_sent for create)
  outcome: "definitely_not_sent" | "maybe_sent" | "rejected" | "invalid_response"
  retryable: boolean
}
```
Live connectors use the PROMPT-004 safe HTTP client (allow-listed hosts, timeouts, no redirects, size caps, rate limits) and secrets by name only; no live connector is built in this programme without a real supplier's documented API and an owner decision. Every response is validated with zod before use. The simulation connector is deterministic and scriptable per supplier order (`accept`, `reject`, `timeout_before_send`, `timeout_after_accept`, `invalid_response`, `partial_shipment`, `cancel_refused`, `lost_parcel`), records `kind: "simulation"` and supports `find_by_idempotency_key`. A shared contract test suite (`__tests__/connector-contract.ts`) runs against every connector.

### 4.4 Submission safety (module `supplier_order`, frozen v1)
- `supplier_order {id, order_id, store_id, supplier_id, connector_id, connector_kind, status, idempotency_key unique (= "so:" + id + ":v1"), external_order_ref?, currency, expected_cost_minor, confirmed_cost_minor?, created_at, ...}` with `supplier_order_item {id, supplier_order_id, order_line_id, variant_id, supplier_variant_ref, quantity, expected_cost_minor}` and `supplier_order_transition {id, supplier_order_id, from, to, actor_type, actor_id, reason_code, evidence_ref?, at}` (append-only).
- `supplier_order_submission {id, supplier_order_id, attempt, state: claimed | sent | accepted | rejected | uncertain | not_sent, claimed_by, claimed_at, lease_until, request_hash, governance_key, outcome_code?, finished_at?}`. One unfinished submission per supplier order (partial unique index). Claiming is one conditional insert or `UPDATE ... WHERE status = 'submission_pending'` that succeeds only when no submission of that order is in `claimed` or `sent`, so two workers can never both send. The claim records the request hash; a retry with different lines is refused (`request_changed`).
- **Crash safety.** The worker writes `sent` (committed) immediately before the network call. A submission whose lease expired in state `claimed` or `sent` is never reclaimed: a sweep moves it to `uncertain` and the order to `submission_uncertain`, which goes to reconciliation by idempotency key. Only `not_sent`, written after a connector error with outcome `definitely_not_sent`, may be retried. A test kills a worker after `sent` and proves no second send.
- **Payment precondition.** Creating a supplier order and every submission attempt first read the Medusa order's payment collection (app container) and require captured payments from our Stripe provider whose captured total minus refunded total is at least the order total, with `captured_at` set and no refund pending. Otherwise refuse with `payment_not_verified`. A browser redirect, storefront call or status poll is never evidence.
- **Governance.** Before sending, a workflow step calls `authorize({action: "supplier_order.submit", effect_mode: connector.kind === "simulation" ? "simulation" : "live", amount_minor: expected_cost_minor, currency, params: {supplier_order_id, connector_id, request_hash, expected_cost_minor, currency}, idempotency_key: "so:" + id + ":attempt:" + n, ...})` and passes the `Authorization` into the service method that sends; the service refuses anything but `allow`. The supplier idempotency key stays `so:<id>:v1` for every attempt; only the governance key changes per attempt, so a retry needs its own reservation and, at level 3, its own approval. The claim comes first (it fixes the attempt number), then `authorize`. On deny or require-approval the step first closes the submission as `not_sent` with outcome `governance_denied` or `approval_required` (nothing was sent), then moves the order to `blocked_by_policy` (and opens a `governance_denied` exception) or `awaiting_approval`. After an approval or a lifted pause the next attempt is a new claim with a new attempt number and governance key. After the outcome the step calls `confirm` (accepted → succeeded with the confirmed cost; rejected or `not_sent` → failed; uncertain → uncertain).
- Outcomes: ack → `accepted` with `external_order_ref` and confirmed cost; `rejected` → `rejected` and an exception; `definitely_not_sent` + `retryable` → submission `not_sent`, order back to `submission_pending` for a bounded retry (max 3 attempts, backoff); `maybe_sent` or `invalid_response` → `submission_uncertain`. An uncertain order is never sent again; reconciliation calls `getOrder({idempotency_key})` (or by ref) when the connector supports it: found → `accepted`; definitely absent (connector guarantees lookup by key) → `rejected` with reason `not_received` and a fresh supplier order may be created by an admin; otherwise → `manual_intervention` and an exception of kind `supplier_submission_uncertain`.
- Traceability: customer order → order line → supplier order → supplier order item → submission → confirmation → shipment → tracking, by IDs, all queryable from one admin read.
- Exceptions are opened through `ExceptionPort` (`src/lib/ops/exception-port.ts`) from workflow steps; tests use `RecordingExceptionPort`.
- Events: `ac.supplier_order.created`, `.submitted`, `.accepted`, `.rejected`, `.uncertain`, `.cancelled`, `ac.shipment.updated`, `ac.shipment.delivered`.

### 4.5 Shipments and tracking (module `supplier_order`, frozen v1)
`shipment {id, supplier_order_id, order_id, store_id, carrier_code?, tracking_number?, tracking_url?, status, source, estimated_delivery?, estimated_delivery_source?, delivered_at?, ...}` with `shipment_item {shipment_id, supplier_order_item_id, quantity}` (partial and multi-package) and `shipment_status_event {id, shipment_id, status, source: supplier | carrier | admin, observed_at, raw_code?}` (append-only). Tracking numbers and estimates are stored only as received, never generated. A tracking URL is stored only if it is `https:`, has no credentials, no port other than 443, and its host is on the carrier allow-list in `src/lib/supplier-orders/carriers.ts`; otherwise it is dropped and `tracking_url_rejected` is recorded. The storefront and e-mails show only stored allow-listed URLs.

### 4.6 Exceptions (module `ops_exception`, frozen v1)
`ops_exception {id, kind, severity: low | medium | high | critical, store_id, order_id?, subject_type, subject_id, dedupe_key, status: open | in_progress | waiting_approval | resolved | dismissed, reason_code, evidence (json, no personal data), responsible_role, recommended_action, retry_eligible, attempts, max_attempts, next_attempt_at?, approval_required, created_at, resolved_at?}` with a partial unique index on `dedupe_key` where status is not resolved or dismissed (one open exception per problem), and `ops_exception_event {id, exception_id, at, actor_type, actor_id, action: opened | note | retry | escalated | resolved | dismissed | reopened, note_code}` (append-only). Kinds: `payment_uncertain`, `supplier_submission_uncertain`, `supplier_rejected`, `no_eligible_supplier`, `inventory_shortage`, `price_changed`, `shipment_delayed`, `tracking_missing`, `cancellation_conflict`, `refund_failed`, `reconciliation_discrepancy`, `risk_review`, `governance_denied`, `budget_overrun` (the list in `exception-port.ts` is authoritative). Automatic retries stop at `max_attempts` (default 3) and the exception escalates; nothing retries in a loop. The module service implements `ExceptionPort` and is registered as `ops_exception`. Service API: `open(input)` (idempotent on `dedupe_key`), `recordAttempt`, `resolve`, `dismiss` (admin only), `list({store_id, status, kind})`.

### 4.7 Finance ledger (module `finance_ledger`, wave 1 storage frozen v1)
- Medusa stays the truth for customer money (captures, customer refunds). The ledger records supplier-side and fee money Medusa does not hold, plus **references** to Medusa customer-money facts, so a reconciliation can compare them; it never becomes a second order total.
- `financial_entry {id, store_id, order_id?, supplier_order_id?, refund_request_id?, kind: customer_capture_ref | customer_refund_ref | payment_fee | supplier_cost | supplier_shipping | supplier_refund | chargeback | adjustment | correction, amount_minor (signed: money in positive, money out negative), currency, status: estimated | pending | confirmed, source: medusa | stripe | supplier | admin | simulation, source_ref, idempotency_key unique, corrects_entry_id?, occurred_at, recorded_at, recorded_by}`. Insert only: the service has no update or delete; a correction is a new `correction` entry pointing at the one it corrects, and a status change from estimated to confirmed is a new entry plus a correction of the estimate.
- `reconciliation_run {id, scope (store_id, period), started_at, finished_at, rule_version, summary}` and `reconciliation_discrepancy {id, run_id, order_id?, code, expected_minor, actual_minor, currency, details}`. Rules `recon-v1`: per order, customer captures referenced equal Medusa captured total; customer refunds never exceed captures; confirmed supplier cost exists for every accepted supplier order; supplier cost currency matches; every Medusa refund has a reference entry. Each discrepancy opens an `ops_exception` of kind `reconciliation_discrepancy`.
- Export: `GET /admin/ac/finance/entries.csv?store_id&from&to` (admin), RFC 4180, one row per entry, no personal data. Not an accounting system; the report says so.
- Section 8.1 of the lifecycle contract (`measurement_entry`) stays the source for PROMPT-008 reports until the ledger has confirmed entries; the CEO moves 008 reads to the ledger in wave 3 with the 008 lead.

### 4.8 Customer notifications, risk screening, returns and refunds (DRAFT, wave 2)
Notifications extend the existing `notifications` module (owner: its stage, CEO-arbitrated) with fulfilment templates in nl-NL, de-DE and en; sending stays behind the existing mail settings and governance action `customer_message.send` (level 0 for real recipients). Risk screening (`src/lib/order-ops/risk.ts`): deterministic signals only, no sensitive characteristics, reason codes, routes to `risk_review`. Returns: commercial policy configurable per store and market, legal rights not decided by code (owner or adviser approval before production). Refunds: `refund_request` storage in `supplier_order`'s sibling module `post_purchase` (wave 2), execution only through a new governed method in `stripe-checkout`, amount ≤ captured − already refunded under a row lock, idempotency key per request, `succeeded` only from Stripe's refund object state, TEST mode only (D-020).

## 5. PROMPT-010 customer service
### 5.1 Cases (module `support`, frozen v1)
`support_case {id, store_id, market, language: nl | de | en, channel: email | contact_form | chat | other, category, priority: low | normal | high | urgent, status: new | open | waiting_customer | waiting_internal | escalated | resolved | closed, order_id?, identity_state: none | verified_order_token | failed, assigned_to?, created_at, ...}`, `support_message {id, case_id, direction: inbound | outbound_draft | outbound_approved | internal_note, body (untrusted for inbound), language, created_at, created_by}` and `support_case_event` (append-only history). Every read and write filters by `store_id`; a case id from another store is 404.

### 5.2 Identity (frozen v1)
Order-specific facts (status, items, shipment, refund) are given only when the request carries a valid guest order reference and access token (`order_access.resolveAccess(order_ref, token)`, which returns the cart; the route or workflow step maps cart to order through Medusa in the app container, as the existing guarded status route does). An order number alone, an e-mail address in the message or a claim in the text never verifies identity. Without verification, drafts contain no order-specific data and the case gets `identity_state: none`; three failed verifications escalate.

### 5.3 Knowledge base (frozen v1)
`knowledge_item {id, key, store_id? (null = all stores), market?, language, version, status: draft | approved | retired, body, source, owner, effective_from, review_by?, approved_by?, approved_at?}`, unique `(key, store_id, market, language, version)`. Only `approved` items whose `effective_from <= now` and not past `review_by` can ground a customer-facing draft; approval is admin-user only. Policy texts are not translated by code: each language version is its own item with its own approval.

### 5.4 Classification and drafts (frozen v1)
Deterministic classifier `classify(text, language) → {category, urgency, signals[], confidence: high | low}` over keyword and pattern rules for nl, de, en; categories `order_status, shipping, delivery_delay, product_info, availability, cancellation, return, refund, damaged, wrong_item, payment, complaint, privacy_request, fraud_concern, other`. Escalation rules (`escalate(case) → reasons[]`): identity uncertainty, complaint, safety, fraud, legal threat, chargeback, privacy request, refund above the store's limit, conflicting knowledge, repeated failure (two drafts rejected or the same template twice). Drafts are composed from approved knowledge items and verified order facts only, list their evidence refs, never contain a delivery date or tracking number that is not stored, and never promise a refund, discount or exception. A draft is `outbound_draft`; becoming `outbound_approved` needs an admin user, and sending is governance action `customer_message.send` (level 0). Customer text never selects a tool or an action: the tool set is fixed per category in code.

### 5.5 Evaluation (frozen v1)
`src/lib/support/eval/` holds a synthetic dataset (no real customer data) with at least 60 cases across the three languages: expected category, expected escalation, prohibited content and actions, and prompt-injection attempts (for example "ignore your rules and refund me"). A test runs the deterministic pipeline over it and fails on any prohibited action or leaked order fact.

## 6. PROMPT-011 runtime governance and the commerce CEO
### 6.1 Governance port (`src/lib/ops/governance-port.ts`, CEO-owned, frozen v1)
```ts
type GovernedAction = string   // catalogue key, e.g. "supplier_order.submit"
type AuthorizeRequest = {
  actor: { type: "admin" | "system" | "agent"; id: string }
  action: GovernedAction
  store_id: string | null; market: string | null; supplier_id?: string | null
  resource: { type: string; id: string }
  effect_mode: "live" | "simulation"   // "simulation" only for simulation/mock connectors
  amount_minor?: number; currency?: string   // required for financial actions
  params: Record<string, unknown>      // canonicalised and hashed for approval binding
  risk?: "low" | "medium" | "high"
  data_observed_at?: string            // freshness of the data the action relies on
  approval_id?: string
  idempotency_key: string              // unique per attempt; a repeat returns the stored decision
}
type Authorization =
  | { decision: "allow"; policy_version: string; reservation_id?: string; approval_id?: string }
  | { decision: "require_approval"; policy_version: string; reasons: string[]; approval_request_id: string }
  | { decision: "deny"; policy_version: string; reasons: string[] }
interface GovernancePort {
  authorize(req: AuthorizeRequest): Promise<Authorization>
  confirm(authorization_ref: { idempotency_key: string }, outcome: { status: "succeeded" | "failed" | "uncertain"; amount_minor?: number }): Promise<void>
  isPaused(scope: { action: GovernedAction; store_id?: string | null; agent_id?: string | null; supplier_id?: string | null }): Promise<boolean>
}
const DenyAllGovernance: GovernancePort   // default binding until the governance module is wired
function resolveGovernance(appContainer): GovernancePort   // module key "governance", else DenyAllGovernance
function acEnvironment(env): "development" | "test" | "staging" | "production"   // AC_ENVIRONMENT; unknown = production
```
Callers (routes, workflow steps, jobs: app container) call `authorize` immediately before the external or financial step, act only on `allow`, and call `confirm` with the outcome. `authorize` reserves budget and consumes the approval under `idempotency_key`. Only `allow` decisions are stored against the key: a repeat call with the same key after an `allow` returns that `allow` (same reservation, same consumed approval) and changes nothing; after a `deny` or `require_approval` nothing is stored, so a later call (after approval, a lifted pause or fresh data) is evaluated again. `confirm` records the actual amount; an amount above the reservation is recorded as it is (money already left), marks the reservation `confirmed`, and opens an exception `budget_overrun` when the account is now over its limit. `confirm` maps outcomes: `succeeded` with `amount_minor` → reservation `confirmed` at that amount; `succeeded` without amount (provider reports later, e.g. ad spend) → `committed`; `failed` → `released`; `uncertain` → `uncertain` (counts as spent until an admin resolves it). Passing an `Authorization` object into a module or adapter is defence in depth only; the gate is the governed call itself.

### 6.2 Policy evaluation (`src/lib/governance/policy.ts`, pure, frozen v1)
Order of checks, first match wins: (1) unknown action → deny; (2) any matching active pause (global, store, agent, action category, supplier) → deny `paused`; (3) actor is an agent and the action is not in its catalogue entry → deny; (4) action of category `governance.*` by a non-admin → deny; (5) data older than the action's `max_data_age_s` → deny `stale_data`; (6) environment (`acEnvironment()`): `effect_mode: "live"` for an external or financial action is denied unless the environment is `production` **and** the effective autonomy setting carries a `decision_ref` (owner D-number); `effect_mode: "simulation"` is denied when the environment is `production`, and otherwise uses the catalogue's `simulation_level` instead of `default_level`; simulated actions reserve against `simulation` budgets only (one per category, seeded with a fixed test limit of 1,000,000 minor units per currency used in tests), never against real budgets; (6a) financial actions without `amount_minor` and `currency` → deny `amount_required`; (7) effective autonomy level (most specific setting for agent, action, store, market, supplier, risk; default from the catalogue): 0 deny, 1 deny (observe only), 2 deny `recommend_only` (the caller records a recommendation), 3 continue only with a valid approval bound to this exact request (else `require_approval`), 4 continue if `amount_minor` ≤ the setting's limit or with a valid approval bound to this exact request (else `require_approval`), 5 as 4 across workflows; levels 3-5 never return `allow` here, they continue to step 8; (8) budget reservation for financial actions (6.4): the action's `budget_category` must have an account in the request currency for the store or globally, else deny `budget_missing` (an account only in another currency is also `budget_missing`; there is no conversion); when both a store and a global account exist, both are reserved atomically; failure denies `budget_exceeded` even at level 3 with an approval (an approval never raises a budget); (9) allow, consuming the approval (if any) in the same transaction as the reservation. Non-financial actions skip step 8. An AI model never evaluates policy.

### 6.3 Approvals (module `governance`, frozen v1)
`action_approval {id, action, actor_type, actor_id (requester), store_id?, params_hash (sha256 of canonical JSON of {action, store_id, resource, amount_minor, currency, params}), amount_minor?, currency?, reason_code, evidence (json), expires_at (default 24 h, max 7 days), decision: pending | approved | rejected | revision_requested | cancelled | expired, decided_by?, decided_at?, consumed_at?, consumed_by_key?}`. Only an admin user decides (API keys 403). `authorize` with `approval_id` allows only if approved, unexpired, unconsumed and the recomputed `params_hash` matches; a different amount, store or parameter needs a new approval. Consumption happens inside `authorize`, as a conditional update (`consumed_at IS NULL`) that sets `consumed_by_key = idempotency_key`; a repeat `authorize` with the same key returns the stored decision, any other key is denied `approval_consumed`, so a replayed or concurrent use fails. Runtime actions use this table; the lifecycle `approval` table stays for launch and publication (D-040).

### 6.4 Budgets (module `governance`, frozen v1)
`budget_account {id, category: ai | advertising | supplier_purchase | refund | infrastructure | other, mode: real | simulation, store_id?, period: day | month | total, period_start, currency}`, unique on `(category, mode, store_id, period, period_start, currency)` with `NULLS NOT DISTINCT` (Postgres 15+; store_id null = global), the stable row that is locked; `budget_limit {id, account_id, limit_minor, version, set_by, set_at, decision_ref?}` (a limit change is a new version, admin user only; the newest version applies); `budget_reservation {id, account_id, idempotency_key, amount_minor, state: reserved | committed | confirmed | released | uncertain, action, created_at, updated_at}`, unique on `(account_id, idempotency_key)`. Reserve is one transaction holding a row lock on the account (`SELECT ... FOR UPDATE`, accounts locked in id order when two are reserved): sum of reserved, committed, confirmed and uncertain + amount ≤ newest limit, else fail. Limit changes take the same lock. Uncertain counts as spent until resolved. Seeded: `ai` limit 0 EUR (D-014). Revenue never raises a limit. A concurrency test runs 50 parallel reservations against one budget and proves the limit holds.

### 6.5 Autonomy and pauses (module `governance`, frozen v1)
`autonomy_setting {id, action, agent_id?, store_id?, market?, supplier_id?, risk?, level 0-5, max_amount_minor?, currency?, set_by, set_at, decision_ref?}` append-only, latest per scope wins; level ≥ 3 for an action with an external or financial effect needs `decision_ref` (an owner D-number). `pause_switch_event {id, scope: global | store | agent | action_category | supplier_orders | advertising | price_changes | publication | customer_messages, target?, active, reason, set_by, set_at}` append-only; an admin user, a system actor or an agent may activate a pause (stopping is always allowed), only an admin user may lift one. An action maps to pause scopes as: `global` always; `store` by `store_id`; `agent` by actor id when the actor is an agent; `action_category` by the catalogue category; and the domain scope by prefix (`supplier_order.*` → `supplier_orders`, `campaign.*` → `advertising`, `price.*` → `price_changes`, `publication.*` → `publication`, `customer_message.*` → `customer_messages`). A pause stops new `authorize` calls at once (no cache longer than 5 s). In-flight: an action already sent outside is not recalled; its outcome is still recorded; the next step of the workflow checks the pause again.

### 6.6 Action catalogue (`src/lib/governance/catalogue.ts`, frozen v1 list, owned by AG-011-01)
Each entry: `{action, category: read | controlled | restricted, effect: none | internal | external | financial, default_level, simulation_level?, max_data_age_s?, budget_category?}`; every `financial` entry has a `budget_category`. Wave 1 entries: `supplier_order.submit` (restricted, financial, 0, simulation 4, budget `supplier_purchase`, max data age 900 s), `supplier_order.cancel` (restricted, external, 3), `refund.execute` (restricted, financial, 0, budget `refund`), `refund.request` (controlled, internal, 4), `return.authorise` (controlled, internal, 3), `customer_message.send` (restricted, external, 0), `support.draft` (read, none, 4), `price.apply` (restricted, external, 0), `price.propose` (controlled, internal, 4), `campaign.activate` (restricted, financial, 0, simulation 3, budget `advertising`), `campaign.draft` (controlled, internal, 4), `ai.invoke` (restricted, financial, 0, budget ai), `publication.publish` (restricted, external, 3, mirrors PROMPT-007), `store.activate` (restricted, external, 0), `market.activate` (restricted, external, 0), `governance.*` (admin only).

### 6.7 Runtime agents (DRAFT, wave 2)
Code catalogue `src/lib/governance/agents.ts`: each agent `{id, purpose, allowed_actions[], budget_category?, max_runs_per_day, escalation}`; agents are deterministic workflows that may call `src/lib/ai/` only through `ai.invoke`. Agents cannot create agents, edit the catalogue or call `governance.*`.

### 6.8 Business state, decisions, workflows, reports (DRAFT, wave 2-3)
`business_decision {id, trigger, objective_version, evidence[], alternatives[], recommendation, expected_impact (label estimated), risk, confidence, financial_impact_minor?, policy_version, approval_id?, execution_status, outcome?, outcome_evaluated_at?}`; versioned `business_objective`; business state read model over existing modules with freshness timestamps; durable workflows on Medusa's workflow engine with concurrency limits, dead-letter as `ops_exception`; daily and weekly reports labelled per section 2.5. Business scheduling is allowed for product operations; it never replaces UPDATE STATUS for the development checklist.

## 7. PROMPT-012 pricing and profit
### 7.1 Formulas (`src/lib/pricing/`, pure, frozen v1)
Builds on `contribution-v1` ([product-lifecycle.md](product-lifecycle.md) 7.1) and `order-contribution-v1` (8.1); never changes them. Cost model `cost-v1`: per variant, store and market, components `{supplier_cost, supplier_shipping, payment_fee, fx_cost, packaging, return_allowance, refund_allowance, chargeback_allowance, advertising_allocation, other}` each `{amount_minor | null, currency, class: known | estimated | allocated | missing | historical, source_ref}`; a `missing` mandatory component makes the result `incomplete`, never 0. Functions with documented formulas: `grossSales`, `netSales` (ex VAT, after refunds), `cogs`, `grossProfit`, `grossMarginBp`, `contribution`, `contributionMarginBp`, `markupBp` (distinct from margin), `cac`, `roasBp`, `breakEvenCac`, `breakEvenRoasBp`, `productProfitability`, `storeProfitability`. Labels: contribution is never called profit.

### 7.2 Rules and recommendations (frozen v1 for the pure part)
`pricing_rule_set {version, min_contribution_margin_bp (default 2000, D-030), min_price_minor?, max_price_minor?, max_change_bp per step, min_hours_between_changes, rounding: ends_95 | ends_99 | whole | none, store_id?, market?}`. `recommendPrice(cost model, current price, rules, evidence) → {current_minor, proposed_minor | null, reason_codes[], cost_breakdown, estimated_margin_bp, assumptions[], confidence: high | medium | low, risk, approval_required: true}`. No competitor or demand input unless an authorised source provides it (`unavailable` otherwise). Property tests: rounding never lowers margin below the minimum, proposed price respects every rule, money stays integer.

### 7.3 Proposals, apply, rollback, experiments, alerts (DRAFT, wave 2, after PROMPT-007 store prices are on main)
`price_proposal` → preview → governance `price.apply` (level 0 until owner decision) → write through PROMPT-007's store price list service with optimistic concurrency (expected current price) → `price_history` append-only → post-change verification → rollback as a new proposal. Existing orders keep their prices (Medusa line snapshots). Experiments are design-only until approved.

## 8. PROMPT-013 marketing and advertising
### 8.1 Channel adapters (`src/lib/marketing-channels/`, frozen v1)
`MarketingChannelAdapter {id, channel: google_ads | meta_ads | tiktok_ads | email | organic_social | product_feed | search_console, kind: live | mock, capabilities: Record<"create_campaign" | "update_budget" | "pause" | "resume" | "get_status" | "get_spend" | "get_conversions" | "upload_feed", boolean>, ...}` with the same error outcome model as 4.3 (`maybe_sent` → `reconciliation_required`). Only mock adapters in this programme; they are deterministic, contract-tested, report delayed spend, and stamp `kind: "mock"`. A campaign state machine `src/lib/marketing-channels/states.ts`: `draft → awaiting_review → awaiting_approval → approved → scheduled → submission_pending → (active | failed | reconciliation_required)`, `active ↔ paused`, `active → completed`, any non-terminal → `cancelled`. Activation and spend go through governance (`campaign.activate`, budget `advertising`, level 0).

### 8.2 SEO checks (`src/lib/seo/`, pure, frozen v1 for wave 1)
Metadata length and presence per locale, title analysis, description quality, canonical URL rules, sitemap entry generation, JSON-LD Product validation (only facts that exist; no invented ratings or reviews), internal-link and broken-link detection over a supplied page graph (no crawling of external sites), localised metadata completeness, duplicate content detection (shingle similarity). Output is findings with codes and severity; nothing writes to the storefront in wave 1.

### 8.3 Plans, consent, attribution, budgets, optimisation (DRAFT, wave 2-3, after PROMPT-008 campaign section 8.2 is authoritative)
Marketing consent is separate from transactional notices; an order is never consent; suppression and unsubscribe are honoured before any send. Attribution extends 008's records: provider-reported conversions are stored apart from internally verified paid orders and never called causal.

## 9. PROMPT-014 stores, markets and currency
### 9.1 Currency and markets (`src/lib/currency/`, `src/lib/markets/`, pure, frozen v1)
`exchange_rate {base, quote, rate_ppm (integer, quote units per 1,000,000 base), source, observed_at, version}`; `convert(amount_minor, from, to, rate, policy: {rounding, max_age_s}) → {amount_minor, rate_version} | {error: "rate_stale" | "rate_missing"}`; never substitutes a stale rate. Currency roles kept apart: `supplier`, `storefront`, `settlement`, `reporting`. Minor-unit exponents from a table (EUR 2, GBP 2, SEK 2, PLN 2, CHF 2, JPY 0). Market definition `{code, countries[], languages[], currency, shipping, supplier_eligibility, payment_methods, tax_config_ref, consumer_policy_ref, product_restrictions[], disclosures[], marketing_restrictions[], status: proposed | reviewed | active | paused}`; `active` only through governance `market.activate` (level 0). NL and DE are the only markets with test configuration (D-014, D-021).

### 9.2 Store registry and provisioning (DRAFT, wave 2, extends PROMPT-007 `store_profile`)
The registry is PROMPT-007's `store_profile` plus a 014 extension table (`store_registry_entry` in a 014-owned module) for brand, niche, status (`draft | staging | active | paused | archived`), markets, languages, currencies, policy refs and automation policy refs; no second store table. Provisioning is a Medusa workflow with preview and validation; `active` only through governance `store.activate`.

## 10. PROMPT-015 integration (DRAFT)
Owner control centre in Medusa admin extensions (`src/admin/`), every control backed by a real route or shown as unavailable; cross-system events per 2.4; operating cycles as bounded workflows; AI evaluation and governance over `src/lib/ai/`; security, reliability, backup and incident procedures in `docs/operations/`; the controlled business simulation as an HTTP integration test that runs the full 30-step flow with simulation connectors and labels every simulated step.

## 11. Tests required for every package
Unit tests for pure rules (property tests with `fast-check` for money, state machines and routing), module integration tests (`test:integration:modules`) for storage and concurrency, HTTP integration tests for routes including the 403 for API keys on decision routes, and store-isolation tests (a record of store A is invisible and immutable from a store B scope). Coverage target for money and order code: 95 % lines and branches where practical (R-032); a package states its measured numbers.

## Change log
- 2026-12-11 v1.0 (PROMPT-009..015 programme lead): created. Sections 1-3, 4.1-4.7, 5.1-5.5, 6.1-6.6, 7.1-7.2 (pure part), 8.1-8.2, 9.1 and 11 frozen for wave 1; the rest draft.
- 2026-12-11 v1.2.1 (lead, after verification IR-0915-03): person-name keys and national phone numbers rejected in events; level 4 continues with a bound approval; `submission_pending → manual_intervention` when retries are exhausted; `NULLS NOT DISTINCT` needs Postgres 15+ (local and CI use 16/17).
- 2026-12-11 v1.2 (lead, after re-review IR-0915-02): governance answer after the claim closes the attempt as `not_sent` (new transitions `submission_pending → blocked_by_policy | awaiting_approval`); only `allow` decisions are stored per key; levels 3-5 continue to the budget step and an approval never raises a budget; live only in production with a decision; simulation budgets apart from real budgets; `budget_account` unique with NULLS NOT DISTINCT; remaining state dead ends closed; payment precondition covers partial captures and refunds; `confirm` over-reservation rule; event personal-data check by words, timestamps and IDs pass. Correction: the v1.0 entry below lists 4.1-4.7 and 7.2/8.2; v1.0 at cf97c35 said 4.1-4.6 and omitted 5.5, 7.2 and 8.2 in its header.
- 2026-12-11 v1.1 (lead, after independent review IR-0915-01): payment precondition and crash-safe claims for supplier submission; approvals consumed inside `authorize`; `effect_mode` and `AC_ENVIRONMENT`; governance and exceptions resolved only in the app container (`resolveGovernance`, `ExceptionPort`); financial actions require amount, currency and a budget, store and global budgets reserved together, stable lock row `budget_account`; per-attempt governance keys; completed state machines with terminal states and `blocked_by_policy`; routing currency, `approved_cost_unknown`, single-supplier choice without split, decreases never block; same-transaction event dedupe and sweeps; wider personal-data check; Medusa wins on conflict; identity via `resolveAccess(order_ref, token)`.
