# Storefront client JS budget (B116-06)

Status: measured, enforced by `pnpm --filter storefront bundle-report` after `next build`.
Owner: frontend-worker

Base: claude/prompt-009-015-wave-2c cec58e7. Next 16.5.1 (Turbopack).

## Finding
The 215 KB gzip figure in B106-10 summed every chunk under `.next/static`, including the
`polyfill-nomodule` chunk (39 KB gzip, core-js). Modern browsers never download it. Real client JS:

| Metric | Before | After |
|---|---|---|
| All chunks incl. polyfills (gzip) | 221.8 KB (19 files, incl. manifests) | unchanged (no code change) |
| All client JS excl. nomodule polyfills | 178.2 KB | 178.2 KB |
| First load, product page | 155.9 KB | 155.9 KB |
| First load, cart | 154.9 KB | 154.9 KB |

About 148 KB of every route is framework (react-dom, next client, runtime). App-specific code per
route is 1 to 7 KB gzip (cart 2.8 KB, product 2.7 KB, checkout 4 KB incl. form). Dynamic imports only
move those bytes to a later request: they do not shrink the total, and they would add a waterfall to
the add-to-cart and checkout forms, so none were added (no behaviour change, per brief).

## Budget
Total client JS excl. polyfills <= 200 KB gzip (now 178 KB). The report script exits 1 above it.
Raw per-route output: `pnpm --filter storefront bundle-report`.
