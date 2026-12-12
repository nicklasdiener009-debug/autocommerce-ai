# PROMPT-008 measurement: handover

Status: authoritative (2026-12-11, handed to the PROMPT-009..015 lead)
Owner: CEO

The PROMPT-008 lead thread has ended. Its remaining queue now belongs to the PROMPT-009..015 lead. Rules: [product-lifecycle.md](../../../architecture/product-lifecycle.md) section 8.1 (v1.6, D-033). Plan: [implementation-plan.md](implementation-plan.md).

## Merged (main)
| PR | Content | Merge commit |
|---|---|---|
| 88 | Plan, D-033, contract 8.1, `src/lib/analytics/types.ts` | merged inside 94 |
| 94 | `commerce_analytics` module (AG-008-01), `order-contribution-v1` and `measurement-v1` rules (AG-008-02) | d256e23 |
| 99 | Order reads, report builder, `/admin/ac/measurement` routes and rate limit (AG-008-03) | b5127cc |

Each one had an independent test-reviewer pass on an exact SHA, then revision rounds and lead acceptance. CI was 8 of 8 green on the merged head.

## In flight: integrate these next
1. **AG-008-04, read refunds and fees from Stripe.** [Brief](AG-008-04-brief.md). Branch `task/AG-008-04-stripe-read`, worker thread "Read Stripe refunds and fees for reports". Head 2f200ba is reviewed: PASS with conditions, and the fixes are accepted. Revision 2 is still open:
   - (a) A refund whose PaymentIntent carries our `metadata.session_id` but maps to no captured order is blocked as `refund_unmapped` and holds `refunds_checked_until`.
   - (b) A real-database test, `integration-tests/http/measurement-stripe.spec.ts`, covers the refund → PI → session → order mapping.
   
   When it reports: re-review only the revision diff. Add `"measurement:stripe-sync": "medusa exec ./src/scripts/measurement-stripe-sync.ts"` to `apps/backend/package.json`. Open a PR, and merge on green CI under D-019.
2. **AG-008-05, cart and checkout counts for test orders.** [Brief](AG-008-05-brief.md). Branch `task/AG-008-05-cart-counts`, head 3204938, reviewed and accepted. It is based on PROMPT-007 wave 3 commit b47a42f, which adds `store_profile.measurement_cart_counts_enabled`, so it waits until that wave is on main. Then wire it in:
   - Implement the `CartCountPorts` with `query.graph`: cart items `withDeleted`, live `order_access` rows only.
   - Call `cartCounts` from `src/lib/analytics/read/report.ts` and add its fields to the products response.
   - Add one HTTP case in `measurement-carts.spec.ts`: switch off reads nothing; one cart counts once.
   
   Send this as one sonnet brief.

## Blocked: owner or adviser
| Work | Waits for |
|---|---|
| Wave 3: product view counter, consent banner, `POST /store/ac/events` | A privacy adviser's answer to spike section 2.6 and the owner reversing D-033 (1) |
| Wave 2: deleting unfinished carts after 30 days | The adviser's answer to D-033 (4). It deletes data, so it needs its own review |
| Contract 8.2: campaigns | An owner decision. Still DRAFT |
| "Nobody wants this" verdict | View counting (wave 3) |
| Measuring per `store_profile.id` instead of the sales channel ID | Optional clean-up after AG-008-05. The two are one-to-one |

## Known limitations (accepted)
- A malformed line total gives `invalid_line` with revenue "0". The product stays `incomplete`.
- A cancelled order with a captured payment counts as paid. Our provider refuses refunds (spike 1.2).
- A refund on a multi-line order is not split automatically. The date holds until a rule exists, and an entry made by hand does not release it either.
- Every number is test data while `assertNoLiveStripeKeys` allows only TEST keys.

## Change log
- 2026-12-11 CEO (PROMPT-008 thread): created at handover.
