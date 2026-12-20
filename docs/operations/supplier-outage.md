# Supplier outage: degraded mode

Status: Active (B167-04)
Owner: CEO (operations)

What happens when a supplier's API times out, answers 5xx or is too slow for a sustained period, so the shop neither oversells nor loses paid orders.

## When a supplier counts as "in outage"
The supplier sync orchestrator marks a supplier `failing` after 3 consecutive failed sync runs (a single timeout never counts). A supplier is in outage while it is marked failing AND its latest stock sync did not succeed. The outage started at the last successful stock sync. Code: `apps/backend/src/lib/supplier/outage.ts`.

## What the system does
- **Stock** (job `ac-supplier-outage-watch`, every 5 minutes): the Medusa stock of every in-stock product the supplier owns drops to the last-known quantity minus `SUPPLIER_OUTAGE_MARGIN_PCT` (default 50 %, rounded down), or to 0 with `SUPPLIER_OUTAGE_STOCK_MODE=unavailable`. It is never raised and never set below what open orders reserve; both are checked again at write time under the same inventory item lock Medusa's own reservations and fulfilments take, so an order placed or fulfilled while the watch runs is respected. The storefront reads the same Medusa stock, so it shows the lower quantity or "unavailable". The first stock feed that works again writes the real quantity back, also when nothing changed at the supplier.
- **Paid orders**: the order-ops sweep does not call the supplier while it is in outage, so no submission attempt is used up and no order goes to manual intervention because of the outage. The order stays `routed` (supplier order `draft` or `submission_pending`) and is looked at again after half the outage so far, at least 1 and at most 15 minutes. Once the outage ends it is submitted as usual. Orders that a supplier already received or might have received (`submission_uncertain`) are not touched.
- **Alert**: after `SUPPLIER_OUTAGE_ALERT_MINUTES` (default 30) one ops exception opens per supplier and outage: kind `shipment_delayed`, store `global`, reason `supplier_outage`, key `supplier_outage:<supplier>:<start minute>`.

## What operations does on the alert
1. Check the supplier's status page or contact them; check the sync runs under Admin → Suppliers.
2. If the outage will last long, consider pausing the supplier's products. Held orders keep waiting; customers can be told about a delay (customer messages need the usual approval).
3. When the supplier works again, nothing else is needed: the next sync restores stock and the sweep submits the held orders. Resolve the exception.

## Settings
| Variable | Default | Meaning |
|---|---|---|
| `SUPPLIER_OUTAGE_STOCK_MODE` | `margin` | `margin` or `unavailable`; any other value counts as `unavailable` |
| `SUPPLIER_OUTAGE_MARGIN_PCT` | `50` | 0..100, share of the last-known quantity held back |
| `SUPPLIER_OUTAGE_ALERT_MINUTES` | `30` | 1..10080, outage minutes before the alert |

## Limits
- Detection uses the sync runs. If only the order API fails while stock sync works, submissions use their normal 3 attempts with backoff and then go to manual intervention (contract 4.4).
- A partial stock run (some pages failed) does not end an outage; stock stays lowered until a run fully succeeds.
- Routing of new paid orders to a failing supplier is blocked (`supplier_inactive`) and retried with the routing backoff (up to about 6 hours) before manual intervention. That is unchanged.
