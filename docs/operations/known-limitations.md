# Known limitations at launch

Status: current (B150-02, 2026-12-13)
Owner: CEO session (kept by the briefs that change a limit)

What the first launch does **not** do, what to do instead, and which decision or brief set the limit. Sources are the decisions register ([decisions.md](../org/registers/decisions.md)), the market and checkout rules ([market-and-checkout-rules.md](../architecture/market-and-checkout-rules.md)) and the worker reports named in each row (`reports-0915/` in the project files). When a limit is lifted, change its row and the matching checklist item in the same change. Branch names mean the work is not on the integration branch yet: confirm before relying on it.

## Sales scope
| # | The launch does not | Workaround for now | Set by |
|---|---|---|---|
| L1 | Take real payments. Stripe is TEST mode only, and a code gate refuses every live key even when the operator switches are set. | Real orders start only after a decision of the owner that supersedes D-051 and a reviewed code change ([activation-checklist.md](activation-checklist.md) step 1, [go-live-checklist.md](go-live-checklist.md) section E). | D-020, D-051 (B119-10) |
| L2 | Apply promotions or discount codes. Every promotion on a store cart is refused (409 `below_store_price`). | Change the product price instead (each store price must meet the 20 % margin, D-032). A promotion rule needs the margin-floor design first (B122-06 proposal). The gates before promotions may be switched on are in [before-enabling-promotions.md](before-enabling-promotions.md). | D-043 |
| L3 | Offer customer accounts. Checkout is guest-only; order status is a signed link. | Customers use the link in the order mail; support finds orders by order number. | D-016 (verification spike V-11) |
| L4 | Sell outside the Netherlands and Germany, or in a language other than Dutch and German (storefront and mails nl and de; the owner digest also has English). | None: other countries have no market, no VAT configuration and no shipping rate, so they cannot check out. A new market is a new brief. | market definitions (`MARKETS = nl, de`), D-045 |
| L5 | Have shipping rates for any other EU country. Only the flat NL EUR 4.95 and DE EUR 5.95 rates (free from EUR 50) exist; they are carrier-neutral and promise no delivery time. | Treat the rates as the owner's to confirm against real supplier shipping costs before launch. | D-045 |
| L6 | Run more than one seller identity or more than one mail sender. One set of `LEGAL_SELLER_*` data and one `MAIL_FROM` serve every store. | Use one legal entity for the first stores; a second entity needs per-store seller data (a new brief). | go-live checklist section B |
| L7 | Calculate VAT with an approved policy. The NL 21 % and DE 19 % rates are labelled test configuration, and the code always charges destination-country VAT with no threshold tracking. | Accountant decides OSS registration from the first sale and confirms rates before real sales (checklist items C1 to C3). | D-021, B119-04 (G1 to G6) |

## Operations and data
| # | The launch does not | Workaround for now | Set by |
|---|---|---|---|
| L8 | Handle live Stripe disputes. With live keys refused no live dispute can arrive; if one does, the webhook answers 503 `live_not_enabled` (logged as an error), so Stripe keeps redelivering it for about 3 days instead of the event being acked and lost. In TEST mode the dispute webhook books the ledger and opens an owner exception (branch `task/B139-01-disputes` at 7a2f2cc2, not merged yet). | Before live: merge and review B139-01, book live disputes in the same change that opens live payments, subscribe the webhook to `charge.dispute.*` and answer disputes in the Stripe dashboard by the due date. | D-051, B139-01 (IR-W2-152 M1) |
| L9 | Refund or cancel through the supplier automatically. Supplier cancellation is a governed path that needs an owner approval; a shipped order cannot be cancelled. | Cancel by hand with the supplier, then record it in the admin; pause `supplier_orders` first if unsure. | D-049, D-050 (pending owner confirmation) |
| L10 | Delete order, invoice and ledger data on request. These are kept for the legal bookkeeping period: 10 years while both markets are served (NL 7, DE 10). The accountant has not confirmed the period. | Deletion requests keep bookkeeping data and anonymise the rest ([data-retention.md](data-retention.md)); the accountant confirms the years (checklist section C). | data-retention.md, decision 2026-12-12 (retention 10 years) |
| L11 | Auto-handle support. Replies are drafts and a person sends every one; `SUPPORT_INTAKE_SWEEP` stays off until a fresh blind test shows no missed escalation. | The owner or support person answers from the admin inbox ([support-handoff.md](support-handoff.md)). | activation-checklist step 7 |
| L12 | Send marketing mail or buy advertising. Marketing mail needs real double opt-in evidence; ads are blocked by the EUR 0 budget and the `advertising` pause. | None at launch; only transactional order mail goes out (after the relay decision). | D-011, activation-checklist step 6 |
| L13 | Count product views or visitors. Measurement uses existing order and cart records only. | Owner digest and measurement report show orders, revenue and contribution; decide analytics after the privacy adviser answers. | D-033 |
| L14 | Run an alert service outside the VM. Alerts come from the in-app alert job (banner and owner mail) and a probe on the VM; a dead VM is caught only by the external heartbeat the owner sets up. | Owner creates the heartbeat account ([observability.md](observability.md) section 3). | observability.md |

## Visibility
| # | The launch does not | Workaround for now | Set by |
|---|---|---|---|
| L15 | Appear in search engines. The site is `noindex` and `robots.txt` disallows everything until both `STOREFRONT_SITE_URL` and `STOREFRONT_INDEXING=1` are set. | Share links directly. Turn indexing on only after the lawyer review and the legal pages are final ([go-live-checklist.md](go-live-checklist.md) section F). | B113-02 (SEO), D-048 |
| L16 | Publish a store by itself. Each store stays unpublished until the owner switches publication on. | Publish per store after the checklist sections A to D are done. | D-032 |
| L17 | Guarantee the German and Dutch copy is reviewed by a native speaker. | Use the review list in [native-speaker-review.md](../i18n/native-speaker-review.md); the German copy uses "du" (D-047). | D-047, D-048 |
| L18 | Run a promotion or discount code even after the block is lifted without the gates in [before-enabling-promotions.md](before-enabling-promotions.md). Known open money issues: a shipping requote skips promotions (IR-W2-163 M1) and a promotion usage limit can be overrun by carts that start in parallel (IR-W2-124 M1). | Keep promotions off (L2). | D-043, IR-W2-124, IR-W2-163 |
