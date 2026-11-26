# Completion report — AG-002-02

Status: authoritative
Owner: CEO

1. **Assignment:** T-002-02, NL/DE storefront for the first shopping journey per [first-shopping-journey.md](../../../architecture/first-shopping-journey.md) v2 (sections 4, 5, 7, 8) and the [AG-002-02 brief](AG-002-02-brief.md). Permission level C1.

2. **Work completed:**
   - `/` market chooser (bilingual, own root layout). Pre-selects from the `ac_locale` cookie or `Accept-Language`, never redirects.
   - `/<locale>` catalogue, `/<locale>/products/<handle>` with option and variant selection, an unavailable state for out-of-stock variants (button disabled) and "sold out" badges.
   - Cart: quantity 1 to 10 (select that auto-submits, with a button that works without JS), remove, and backend subtotal, shipping, VAT and total shown as returned. Line titles are re-read in the current locale.
   - Checkout details form with only the contract fields. Country is fixed to the market. Client hints (required, email, NL/DE postcode pattern) are checked again in the server action. Backend error codes are shown per code in NL/DE. Then: cart email and address, the single demo shipping option, the start route, the httpOnly cookie `ac_order_<order_ref>`, and a redirect to `https://checkout.stripe.com` only.
   - `/<locale>/checkout/return?ref=`: the state comes only from `GET /store/ac/orders/:order_ref/status`. Pending refreshes every 2 s for up to 60 s, then a manual button. Paid shows the confirmation. Failed, expired and canceled each have a state. Without a cookie nothing is shown. `/<locale>/checkout/cancelled?ref=` keeps the cart. `/<locale>/order/<order_ref>` is the bookmarkable page.
   - Language switcher on every page and the chooser: a form POST to `/switch-market`. It keeps the path and query, moves the cart region and `locale` in the backend, sets `ac_locale`, and answers 303 (a full page load, so `<html lang>` changes).
   - Stale or completed cart: notice shown, cookie dropped by a server action, new cart on the next add. After a paid order the cart cookie is dropped.
   - Demo banner on every page. Localised not-found (`[locale]/not-found.tsx`) and error pages, plus a bilingual `global-not-found` for unknown prefixes. Mobile-first CSS modules, 44 px targets, visible focus ring, labels, `aria-describedby` and `aria-invalid` on fields, skip link, `role=alert` for errors.
   - 8 original placeholder SVGs in `public/demo/`.
   - Test ids and env names match the E2E suite (PR #13, `e2e/support/testids.ts`), agreed through the CEO and E2E threads.

3. **Files created:** `apps/storefront/app/(chooser)/{layout,page}.tsx`, `app/[locale]/{layout,page,not-found,error}.tsx`, `app/[locale]/products/[handle]/{page.tsx,product.module.css}`, `app/[locale]/cart/page.tsx`, `app/[locale]/checkout/{page.tsx,checkout.module.css}`, `app/[locale]/checkout/return/page.tsx`, `app/[locale]/checkout/cancelled/page.tsx`, `app/[locale]/order/[ref]/page.tsx`, `app/global-not-found.tsx`, `app/switch-market/route.ts`, `components/*` (Shell, LocaleSwitcher, CartLink, MarketChooser, ProductGrid, ProductPurchase, CartContents, QuantitySelect, CheckoutForm, PaymentStatus, PendingPoller, OrderStatusSection, ForgetStaleCart, StatusMessage, with CSS modules), `i18n/{config,types,index,nl,de}.ts`, `lib/{actions,store,catalogue,cart,cart-page,checkout-form,payment-state,order-page,page-locale,cookies,money}.ts`, `lib/medusa/{client,types}.ts`, `public/demo/*.svg` (8), `__tests__/*` (8 test files plus fixtures), this report.

4. **Files modified:** `apps/storefront/{next.config.ts,.env.example,README.md}`, `app/globals.css`, `vitest.config.ts` renamed to `vitest.config.mts` (removes the Vite ESM warning), the storefront section of `docs/engineering/local-development.md`. Removed: the create-next-app page, layout, CSS, SVGs and the foundation smoke test. No dependency or lockfile change.

5. **Important decisions:**
   - **No new packages.** Plain `fetch` instead of `@medusajs/js-sdk`, `react-dom/server` for render tests.
   - **All Medusa calls are server-side.** That covers Server Components, server actions and one route handler. The env names `NEXT_PUBLIC_MEDUSA_BACKEND_URL` and `NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY` were requested by the E2E thread. They are referenced only in `lib/medusa/client.ts`, so no backend value is in the browser bundle. They must be set before `next build` (inlined).
   - **Cart creation sends `{ region_id, locale }` without `sales_channel_id`.** Medusa uses the publishable key's single sales channel. This differs from the contract text in section 4 ("`{ region_id, sales_channel_id }`") because the storefront has no way to know the channel ID without another env value. Proposed contract wording: "sales channel taken from the publishable key". The backend thread was told.
   - **Language switch is a form POST with a 303 response,** not a client navigation. The reason is that Next 16 Cache Components keeps the previous route hidden in the DOM (React Activity). After a locale change that left two headers in the DOM. A full load also gives the right `<html lang>`.
   - **Images.** Only `/demo/*.svg` is ever rendered, and absolute URLs are reduced to that path. A product without a local image is hidden (contract: at least one image).
   - **Catalogue rules.** A product is hidden unless it has a title, a description, an image, and every variant has a SKU and a price. The price shown is `calculated_amount_with_tax ?? calculated_amount`. The storefront does no arithmetic on payable amounts. It only formats amounts and picks the lowest price for "from".
   - **No `use cache`.** All data is fetched at request time inside Suspense, so the build needs no backend. Prerendered shells are static.

6. **Tests performed (exact commands):**
   - `pnpm check` (repo root, Node 26.13.1, pnpm 10.28.0: format, lint, typecheck, test, build for both apps)
   - `python3 scripts/check_docs.py`
   - `python3 -m unittest discover -s scripts/tests`
   - `pnpm --filter @autocommerce/storefront test`
   - Local smoke journey: `next build` and `next start` against a throwaway mock of the Store API and the two custom routes (scratchpad only, not committed), driven by a Playwright script on iPhone 13 and 1280×900 viewports. Stripe was stubbed by intercepting `checkout.stripe.com`.

7. **Test results:**
   - `pnpm check`: exit 0, `Tasks: 2 successful, 2 total` for each stage. Storefront `Tests 63 passed (63)` in 9 files.
   - `check_docs.py`: exit 0. Script tests: `Ran 58 tests ... OK`.
   - Smoke journey, both viewports: chooser to NL catalogue (3 cards); PDP with variant S unavailable and add disabled; M added, cart count 1. Switch to DE kept `/de/products/demo-t-shirt`, `lang=de-DE`, count 1 and the German title. Quantity 3 gave cart total "66,00 €" and the select showed 3. Invalid email showed 6 field errors. Backend code `item_unavailable` showed its German message. A valid form redirected to checkout.stripe.com with httpOnly `ac_order_*` and `ac_cart`. The return page went pending, then paid (#1001, 66,00 €, 1 line). The cart cookie was dropped. Another browser on the order URL got `no_access` and no data. The cart page was then empty. A 404 locale prefix gave HTTP 404. An unknown product showed the localised not-found page (HTTP 200 after streaming, with `noindex`).
   - Route weight (browser-loaded, uncompressed, smoke build), `next build` no longer prints sizes:

     | Route | JS | CSS | HTML |
     |---|---|---|---|
     | `/` | 448 KB | 4.8 KB | 25 KB |
     | `/nl` | 503 KB | 12.2 KB | 24 KB |
     | `/nl/products/<handle>` | 489 KB | 12.2 KB | 27 KB |
     | `/nl/cart` | 486 KB | 12.2 KB | 22 KB |
     | `/nl/checkout` | 490 KB | 12.2 KB | 22 KB |
     | `/nl/checkout/return` | 472 KB | 12.2 KB | 24 KB |
     | `/nl/checkout/cancelled` | 470 KB | 12.2 KB | 22 KB |

     All client chunks together are 206 KB gzipped. Most of the JS is the React/Next runtime.

8. **Known defects:**
   - An unknown product handle returns HTTP 200 with the not-found UI (Next streams after the shell). It has `noindex`. A true 404 would need the product lookup before the shell.
   - Translations are hand-written and marked `review: needed`.

9. **Remaining work:**
   - Run against the real backend (T-002-01) and real Stripe in CI (T-002-03, PR #13). Not done here: no backend branch was available and api.stripe.com is blocked in the cloud (D-020).
   - Axe scan runs in the E2E suite, not here.
   - The CEO decides on the `sales_channel_id` wording (item 5).

10. **Risks:**
    - Store API field names (`*variants.calculated_price`, `+variants.inventory_quantity`, `variant.options[].option_id`, line item `product_id`) are checked against Medusa 2.23.0 source and starter conventions, but not yet against the seeded backend (GUESS until T-002-01 lands).
    - The status route response shape is taken from contract section 7.
    - Hidden Activity routes can confuse DOM-based tests (the E2E thread already filters by visibility).

11. **Dependencies:** T-002-01 backend (seed, start route, status route, `/demo/*.svg` image paths), T-002-03 E2E workflow (env names, test ids).

12. **Confidence and limitations:** High for the storefront logic: unit, render and smoke runs cover every page state. Medium for live integration until the backend lands. Nothing in this report was run against real Medusa or real Stripe.

13. **Recommended next steps:** Merge after T-002-01, then run the E2E workflow from PR #13. Have a native speaker review `i18n/nl.ts` and `i18n/de.ts`. Later, a `use cache` layer for catalogue reads once a backend is available at build or revalidation time.

14. **Git branch and commit reference:** branch `claude/project-thread-9omk44`, based on `main` 886ea24. Commit: see the PR.

## Addendum 2026-11-26: security review fixes (security-review.md, PR #17)
- **S-01:** `next.config.ts` `headers()` now sends these on every path: `Content-Security-Policy: frame-ancestors 'none'; base-uri 'self'; form-action 'self' https://checkout.stripe.com`, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin` and a restrictive `Permissions-Policy`. HSTS stays with the TLS proxy. Checked with `curl -sI http://localhost:8000/nl/cart` on a production build: all five headers are present.
- **B-01 (storefront part):** only a 404 from the status route means "no access". A 429, any other non-2xx, or a 5xx now shows "status temporarily unavailable" with a retry button (`data-state="unavailable"`, `data-testid="status-retry"`), never "open from the browser you ordered with".
- **B-06:** the new start-route code `payment_pending` (409) has its own NL/DE message. Contract section 5 still needs the code added (CEO).
- **S-02:** `line_id` and `variant_id` from forms must match `^[A-Za-z0-9_-]{1,64}$` (`lib/ids.ts`) before any Store API call.
- **S-03:** a new httpOnly index cookie `ac_orders` (refs, oldest first) caps order-token cookies at 5. The oldest `ac_order_<ref>` is deleted when a sixth order starts. A restart of the same cart reuses its ref.
- **S-04:** `/switch-market` now requires `Origin` equal to the request origin, or `Sec-Fetch-Site: same-origin`. A POST with neither gets 403 (curl check: no Origin gives 403, same origin gives 303).
- **S-05 (Info), not changed:** the env names stay `NEXT_PUBLIC_*` because the E2E workflow uses them. They are still read only in `lib/medusa/client.ts`. `server-only` would be a new package.
- **Tests:** `pnpm check` exit 0. Storefront Vitest `Tests 77 passed (77)` in 10 files; the new `__tests__/security.test.ts` covers each fix above.

## Change log
- 2026-11-26 AG-002-02: created.
- 2026-11-26 AG-002-02: addendum with the security review fixes (S-01 to S-04, B-01, B-06).
