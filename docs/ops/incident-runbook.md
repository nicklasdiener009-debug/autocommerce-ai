# Incident and support runbook (one page)

Status: proposed
Owner: CEO (B113-05)

Short on-call version. Full detail: [incident-response.md](../operations/incident-response.md) (severities, controls, procedures), alert-rules.md (alert list and log lines; on branch `task/B106-08-observability-alerts` until merged), [backup-restore.md](../operations/backup-restore.md) (restore drill, verified in B106-09), [troubleshooting.md](../operations/troubleshooting.md). Nothing here is live yet: no real payments, suppliers or customers exist.

## Always, in this order
1. **Contain.** Pause the narrowest scope that stops the harm; `global` if unsure (control centre, Pauses page, or `POST /admin/ac/governance/pauses`). A pause stops supplier order submission and market activation; it does not stop checkout or customer e-mails. To stop those, stop the processes: `docker compose -f docker-compose.staging.yml stop backend worker storefront`.
2. **Tell.** SEV1 to the owner at once, SEV2 the same day, SEV3 in the daily summary. Ids only: no secrets, personal data or webhook payloads.
3. **Keep evidence.** Log lines, ids, and `pg_dump -Fc` before any data repair. Never delete or edit ledger rows; append a `correction`.
4. **Fix, verify, lift the pause** (admin user), **write it up** within 5 working days (risks register, incident id `INC-YYYYMMDD-N`).

Who decides: the owner decides refunds, customer messages, anything at a supplier or payment provider, and any authority notification. The CEO diagnoses and fixes. Never mark a payment paid by hand.

## Who to inform
| Who | When | How |
|---|---|---|
| Owner | every SEV1 and SEV2, any customer or money impact | Claude project, ids only |
| Supplier | only the owner, after the owner decides | owner's own channel |
| Stripe | only the owner (disputes, key rotation) | Stripe dashboard |
| Customers | only the owner approves wording | support inbox reply |
| Data protection authority | personal-data breach: the owner (controller) decides within 72 h; CEO prepares facts (what, when, which record ids) | owner |
| Lawyer / accountant | legal or tax question the owner raises | owner |

## 1. Payment failure spike (SEV2; SEV1 if captures pile up without orders)
Signals: `[stripe-webhook] webhook.rejected` more than 5 in 15 min, `payment.amount_mismatch`, `payment.orphaned`, `[notifications] payment.unreconciled`, exception kind `payment_uncertain`.
1. All rejected with invalid signature: check `STRIPE_WEBHOOK_SECRET` first.
2. Nothing to pause (the webhook only records). Resend failed events from Stripe; processing is idempotent.
3. Open the exception in the control centre (Exceptions) and add a note.
4. Verify: each affected cart has an order or a recorded refund decision; no new `payment.unreconciled` for an hour; reconciliation run shows no `capture_ref_mismatch`.
Detail: incident-response 5.1, troubleshooting "Webhook delivery failure".

## 2. Supplier outage or rejects (SEV3; SEV2 if `uncertain`)
Signals: `[supplier_order] submit.outcome` with `outcome=rejected|not_sent` more than 3 in 1 h, supplier health `failing`, exceptions `supplier_rejected`.
1. Pause the supplier (`POST /admin/ac/suppliers/:id/status {"status":"paused"}`); add a `supplier_orders` pause if submissions keep failing.
2. `outcome=uncertain` (SEV2): **do not resend.** Check the supplier's own records, then `POST /admin/ac/supplier-orders/:id/reconcile`.
3. Orders stuck in `blocked_by_policy`: after the cause is fixed, `POST /admin/ac/supplier-orders/:id/reset`.
4. Tell the owner about delayed customers; the owner decides on messages and refunds.
5. Verify: no open `supplier_submission_uncertain`; one supplier order per order line.
Detail: incident-response 5.2 and 5.6.

## 3. Stock oversell (SEV3; SEV2 if repeated)
Signals: supplier orders rejected for stock, customer reports, `Stale stock` count in the owner overview, stock alerts.
1. Unpublish or remove the product from the sales channel in Medusa admin (publication pause is planned, not wired).
2. List affected orders (Medusa orders plus `GET /admin/ac/supplier-orders?store_id=&order_id=`).
3. Owner decides per order: wait for restock, cancel, or refund. Cancellation at the supplier is an external action by the owner.
4. Fix the stock source (supplier sync run), republish through the normal review. Verify the next sync shows fresh stock.

## 4. Data restore (SEV1/SEV2, only if data is lost or corrupted)
Full procedure and drill result: backup-restore.md section 4 and 5. Order matters:
1. `global` pause (evidence first: `pg_dump -Fc` of the damaged state).
2. Stop `worker` and `storefront`; restore the snapshot; run `pnpm db:migrate` (a no-op on a restored DB, verified in the drill).
3. **A restore erases pauses set after the snapshot, including the one from step 1.** Start only `backend`, re-activate `global`, confirm it, then start `worker`, then `storefront`.
4. Reconciliation run: ledger, orders and payments must agree; unresolved gaps become exceptions for the owner.
5. Lift the pause only after the check. Timings in the drill (about 3 s) are not an RTO figure.
Backup failed (`BACKUP_FAILED` marker, or older than 26 h): SEV2, see backup-restore.md.

## 5. Pause and resume stores
- Pause: control centre, Pauses page: pick scope (`global`, `store`, `supplier_orders`, `advertising`, `agent`, ...), enter a reason, confirm. Active pauses show on the overview; `history=true` shows who and why.
- Resume: lift the pause (admin user) only after you know why it was set. Never lift to "get things moving".
- Governance denying everything is safe; wrong-allowing is an AI permission failure: `global` pause, then investigate.
- After resume: one simulated submission end to end; move blocked supplier orders back with `/reset`.

## Support side (customer reports during an incident)
- Support page lists cases; escalated ones also count on the overview. A customer report about money or personal data is an incident: SEV1/SEV2 above, not a support ticket.
- Reply only with owner-approved wording. No promise of refunds or dates before the owner decides.
- Support backlog alert: 20 tickets or oldest 24 h (SEV3).

## Change log
- 2026-12-12 B113-05: created.
