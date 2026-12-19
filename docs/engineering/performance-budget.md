# Storefront performance budget

Status: draft (B161-06)
Owner: frontend

## What is checked
`python3 scripts/perf/budget.py [--build] [--json]` sums the gzip size of client JS and CSS each route loads (root main files plus the route's client chunks, read from `apps/storefront/.next` after `next build`). Budgets: [scripts/perf/budgets.json](../../scripts/perf/budgets.json) (about 10 percent above the measured baseline). Exit 1 when a route is over. Not wired into CI by design (no CI cost); run it before merging storefront changes.

Baseline on main 92cd053: home 154.8 KB JS / 3.7 KB CSS, product 156.2 / 3.3, cart 155.1 / 3.3, checkout 156.5 / 3.3 (gzip). There is no separate category route: the product grid is on the home page.

## LCP and CLS (not measured here)
No browser was available in the build container, so LCP and CLS are not measured; GUESS: low, because every catalogue image has a fixed width and height (`components/CatalogueImage.tsx`) and the first product image is preloaded. To measure: `npx lighthouse http://localhost:8000/nl --only-categories=performance` against `next start` with seeded data, for `/nl`, `/nl/products/<handle>`, `/nl/cart`, and record LCP, CLS, JS transfer here. Suggested targets: LCP under 2.5 s, CLS under 0.1.

## Cheap wins applied
- Product grid: the first two cards' images are `priority` (preloaded, eager), all others stay lazy.
- Already fine: fixed intrinsic image size (no layout shift), `sizes` set on every image, cart thumbnails 96 px.
