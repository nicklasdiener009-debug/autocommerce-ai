# Catalogue launch dry run

Status: active (B164-04)
Owner: operations

Before the first real products go live, check which supplier variants could be sold above the margin floor. Read-only: no import, no price write, no supplier network call (a feed file only).

```
pnpm --filter @autocommerce/backend catalogue:dryrun <feed.csv> [report-out=<path.md>]
```

The feed uses the acme-products columns (`variant_id`, `net_price`, `currency`, `qty`, `category`, `images`; sample: `apps/backend/src/scripts/supplier-samples/acme-products.csv`). Logic: `apps/backend/src/lib/catalogue/launch-dryrun.ts`, which calls the same `recommendPrice` as the pricing module (margin floor 20 percent, no category overrides, missing cost = breach, D-043).

A variant is UNSELLABLE when the cost is missing, zero or not a number, the currency is not EUR, or no price reaches the floor. Out of stock, missing image and missing category are notes only. The exit code is 1 when any variant is unsellable. Shipping (EUR 4.95), payment fee and VAT are estimates from `DEFAULT_CONFIG` (VAT is the D-021 test configuration); replace them with real figures before relying on the prices.

How products enter the shop: supplier sync (`supplier:sync`, B-series connectors), the CSV/JSON import (`catalogue:import`, preview unless `apply`), or the admin catalogue-import screen. This dry run sits in front of any of them.
