# Owner guide to the control centre

Status: proposed
Owner: CEO (PROMPT-009..015 lead)

A plain-language guide for the shop owner. It explains what you see in the Medusa admin under "Control centre", what needs your decision, how to stop things, and how to read the reports. Nothing here switches anything on. State 2026-12-12: only wave 2a is on main; some pages described here arrive with waves 2b and 2c. To go live, follow [activation-checklist.md](activation-checklist.md). The technical rules are in [commerce-operations.md](../architecture/commerce-operations.md).

## The idea in one minute
The system proposes and does routine work. Anything that spends money, changes a price, contacts a customer or orders from a supplier is checked by a rule engine ("governance") first. The rule engine says allow, ask the owner, or deny. Today everything runs in simulation or Stripe TEST mode, so no real money moves and no real customer is contacted.

## Where to find things
Open the Medusa admin and choose "Control centre". Pages (some are still being completed; a control that has no working route is shown as unavailable, not as a button that does nothing):
- **Overview.** The current environment, what needs attention, and how fresh the data is.
- **Approvals.** Requests waiting for your decision.
- **Budgets.** Spending limits per category (ai, advertising, supplier purchase, refund, infrastructure) and how much is used.
- **Pauses.** The stop switches.
- **Exceptions.** Things that went wrong or look wrong.
- **Finance.** The ledger and reconciliation.
- **Supplier orders.** Orders placed with suppliers and their state.
- **Support.** Customer cases and their escalations.
- **Further areas** (pricing, marketing, stores, post-purchase) appear under the wave 2 pages.

## Approvals
- An approval is a request such as "apply this price" or "refund this order", with the reason, the evidence and the exact amount.
- You can approve, reject, or ask for a revision. Only a signed-in admin user can decide; API keys cannot.
- An approval is bound to the exact request. If the amount, store or details change, a new approval is needed. It expires (default 24 hours, at most 7 days) and works once.
- The person or agent who asked cannot approve their own request. A second person decides.
- When unsure, reject or ask for a revision. A rejected request can simply be asked again.

## Pauses (the stop switches)
- A pause stops a kind of action: everything (global), one store, one agent, or a category such as supplier orders, advertising, price changes, publication or customer messages.
- Anyone, including the system and agents, may switch a pause on. Only an admin user can lift one. Stopping is always safe and allowed.
- Pause first, investigate second. A paused action simply waits; nothing is lost.

## Exceptions
- An exception is a recorded problem: a budget overrun, a paid order that cannot be cancelled without refunding, a supplier order in an uncertain state, a reconciliation difference, a refused governance request.
- Each one has a kind, an order or store, and a history. You close one by resolving it with a note, or by dismissing it. Some kinds need an approval to dismiss.
- "Uncertain" means the system does not know whether the outside step happened (for example a message that may or may not have been sent). It is never repeated automatically. Check by hand first.
- A paid order cannot be cancelled while money is still captured; the cancel is refused with "refund required" and an exception is opened. Refund first, through the governed path, then cancel.

## Autonomy levels
Each action has a level from 0 to 5: from "only propose" up to "act on its own within a limit". Everything starts at 0 or the safe default. Raising a level for something external or financial needs your decision number (a D-number) and, for money, a maximum amount. Lower a level at any time.

## Reports
Every number in a report carries a label so you can tell how much to trust it:
- `actual`: confirmed from a real record.
- `estimated`: calculated from assumptions.
- `pending`: will be known later.
- `incomplete`: some inputs are missing.
- `simulated`: from a simulation connector, not real.
- `unknown`: not known, with the reason.
Profit lines say what they leave out. A figure with something left out is capped at `estimated`. Finance export is a CSV for your accountant's convenience; it is not an accounting system.

## What you do day to day
1. Open Overview. Check the environment label and anything marked for attention.
2. Clear Approvals (decide or reject).
3. Look at Exceptions; resolve or escalate.
4. Skim the daily report and check the labels.
5. If anything looks wrong: pause first, then investigate. For a serious event follow the incident procedure (`docs/operations/incident-response.md` once the wave 2 branch is merged).

## What it will not do
- It will not spend above a budget limit, and an overrun opens an exception.
- It will not use a live Stripe key (D-020) or send support replies on its own; support auto-handling is not ready (blind set 10 found a safety miss; see the activation checklist step 7).
- It will not apply promotions below the store price (D-043, recorded in the decisions register; the code is not on main yet).
- It will not message customers for marketing without proven consent.
- It will not change anything you did not approve at the level you set.

## Routine (B133-04)
- **Daily (10 minutes).** Overview (environment label, attention items), Approvals, Exceptions, then the daily report labels.
- **Weekly.** Read the Monday owner digest, Finance reconciliation runs (any discrepancy open?), Support queue age, pricing alerts, and the data-retention counts.
- **Monthly.** Backup restore drill result ([backup-restore.md](backup-restore.md)), accountant export (Finance CSV), dependency and licence notes.

## Exception types and the action
| Kind | What it means | Your action |
|---|---|---|
| payment_uncertain | A payment may have been taken without a matching order | Check Stripe test dashboard, then reconcile; never retry by hand |
| supplier_submission_uncertain | Unknown whether the supplier got the order | Ask the supplier; resolve via reconciliation, never re-send blindly |
| supplier_rejected | Supplier refused the order | Choose another supplier or refund the customer |
| no_eligible_supplier, inventory_shortage | Nothing can fulfil the line | Contact the customer; refund or wait |
| price_changed | Supplier cost moved | Review the pricing proposal; margin floor is 20% |
| shipment_delayed, tracking_missing | Late or no tracking | Chase the supplier; the customer gets a notice |
| cancellation_conflict | Cancel and fulfilment collided | Open the order, decide cancel or ship |
| refund_failed | The refund did not complete | Check the order, then retry through the governed refund |
| reconciliation_discrepancy | Ledger and payments differ | Accountant check; do not edit the ledger, add a correction |
| risk_review, governance_denied | A rule stopped something | Read the reason; approve only if it is right |
| budget_overrun | A budget limit was passed | Raise the limit or stop the spending |
| operating_cycle_failed | The CEO cycle failed | Read the error, pause if repeated |

## Refunds and returns
- A refund goes through an approval and the governed refund path; the money lock allows one money action per order at a time (a second shows "order busy": wait a minute).
- A return: confirm the parcel, then refund items. Shipping refunds are capped at the shipping paid (D-065): a refund linked to a return gets the shipping only when it completes the order's return, minus what earlier refunds already took beyond the item totals. A plain goodwill refund has no shipping label, so it is capped only by the captured money that is not yet refunded, and it lowers the shipping a later completing return can refund. Supplier-cancelled lines count as returned.
- A paid order is never cancelled before it is refunded.

## Support escalations
- Replies are drafted, never sent on their own. Escalate to you when a case mentions legal threats, chargebacks, injury, or personal-data requests (privacy requests are due in 30 days; see [data-retention.md](data-retention.md)).
- Sent replies are anonymised after sending (recipient and personal data), the text stays.

## Never do
- Never put a live Stripe key anywhere (the backend refuses to start with one).
- Never edit the database by hand, delete ledger rows, or delete orders, payments or invoices.
- Never share ORDER_LINK_SECRET or other secrets in chat, tickets or mails.
- Never switch on a schedule or a feature flag in production without the go-live checklist.
