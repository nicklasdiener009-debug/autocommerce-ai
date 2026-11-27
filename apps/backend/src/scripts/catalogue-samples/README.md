# Catalogue import sample feeds

Synthetic test data only (no real products, suppliers or images). Format:
[catalogue-import.md](../../../../../docs/architecture/catalogue-import.md).

- `demo-supplier.json`: canonical JSON, source `demo-supplier`, 2 products.
- `demo-supplier.csv`: canonical CSV, source `demo-csv-supplier`, 2 products, 4 variant rows.

Preview, then apply:

    pnpm --filter @autocommerce/backend catalogue:import src/scripts/catalogue-samples/demo-supplier.json
    pnpm --filter @autocommerce/backend catalogue:import src/scripts/catalogue-samples/demo-supplier.json apply publish
