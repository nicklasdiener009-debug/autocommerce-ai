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

## GPSR data (B168-11)
Fail closed: a product without complete GPSR Art. 19 data is `UNSELLABLE` with reason `gpsr_missing` or `gpsr_invalid:<field>` (for example `gpsr_invalid:manufacturer.address`, `gpsr_invalid:responsible_person` for a non-EU manufacturer). Optional feed columns: `manufacturer_name`, `manufacturer_address`, `manufacturer_contact`, `manufacturer_country`, `eu_rp_name`, `eu_rp_address`, `eu_rp_contact`, `eu_rp_country`, `warning_de`, `warning_nl`. The canonical supplier feed carries only a manufacturer name, so address and contact must be added by hand or by the supplier. Switches: `CATALOGUE_GPSR_REQUIRED=0` (backend import and dry run) and `STOREFRONT_GPSR_REQUIRED=0` (storefront) turn the gate off for demo data only. Import errors in the admin import report show the same reason on publish.
