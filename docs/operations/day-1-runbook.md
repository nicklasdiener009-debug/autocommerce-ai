# Day-1 operations runbook

Status: proposed (B181-06)
Owner: CEO (operations)

One page for the first day and first weeks after launch. It only links to the runbook that owns each topic; if a step here and its source differ, the source wins. Nothing here switches anything live: Stripe stays in TEST mode until the owner says otherwise. No production server has run any of this in a live incident yet.

## 1. Who does what
| Who | Does | Never does |
|---|---|---|
| Owner (one-click or paste steps) | Decides approvals, refunds, pauses, support escalations; pastes secrets into the server env; confirms live Stripe | Edits the database by hand, shares secrets in chat |
| Operations agent (Claude) | Runs the daily routine, drafts replies, reconciles, prepares the weekly digest, runs the restore drill | Sends a customer message, spends money or goes live without owner approval |
| Support engineer role | Triages the escalated queue, drafts replies | Sends without a person approving |

Rules for both: pause first, then investigate; severity and roles are in [incident-response.md](incident-response.md) sections 1 and 2.

## 2. Daily (10 minutes)
1. Control centre Overview: environment label and attention items ([owner-guide.md](owner-guide.md)).
2. Clear Approvals, then Exceptions.
3. Support queue: `GET /admin/ac/support/queue`; read [support-handoff.md](support-handoff.md).
4. Skim the daily digest ([daily-digest.md](daily-digest.md)) and the alerts that fired ([launch-week-alerts.md](launch-week-alerts.md), [../ops/alerts.md](../ops/alerts.md)).

Weekly: Monday owner digest, finance reconciliation (any open discrepancy), support queue age, pricing alerts, retention counts. Monthly: restore drill, accountant export ([../ops/accountant-export.md](../ops/accountant-export.md)).

## 3. If an alert fires
| Signal | Go to |
|---|---|
| Any page, severity unclear | [incident-response.md](incident-response.md) section 4 (same frame every time), pick the higher severity |
| Failed deploy, bad migration, webhook outage, supplier feed outage | [rollback-playbooks.md](rollback-playbooks.md) |
| Backend, database, Redis, Stripe, webhook, cart or order creation fails | [troubleshooting.md](troubleshooting.md) |
| Owner-facing exception kind | Table "Exception types and the action" in [owner-guide.md](owner-guide.md) |
| Alert list and owner action per page | [launch-week-alerts.md](launch-week-alerts.md) |

## 4. Refunds and returns
Rules in [owner-guide.md](owner-guide.md) "Refunds and returns": every refund goes through an approval and the governed refund path; one money action per order at a time ("order busy": wait a minute); a paid order is never cancelled before it is refunded; goodwill and return shipping refunds are capped at the shipping paid. A refund refused with `refund_exceeds_return`, `refund_exceeds_captured`, `return_value_required` or `ordered_required`: follow [troubleshooting.md](troubleshooting.md) "Refunds of returns". A `refund_failed` exception: check the order, then retry through the governed refund. Stripe webhook must subscribe `refund.failed` and `charge.refund.updated` ([owner-launch-todo.md](owner-launch-todo.md)).

### 4a. Recipe: approve a return (approval 1) and refund it (approval 2)
Two people are needed: the person who asked cannot approve their own request (`self_approval`), a second admin user decides. `<ID>` values come from the list calls; `store_id` here is the **sales channel id** (`sc_...`), not `acstore_...` (F-10). All calls need an admin login: `POST /auth/user/emailpass {email, password}` returns a token, then send `Authorization: Bearer <token>` (an API key cannot decide). Body fields are strict: an unknown field is a 400.

1. Find the return: `GET /admin/ac/post-purchase/returns?store_id=sc_...&status=requested`. Note its id (`pprtn_...`).
2. Ask to authorise: `POST /admin/ac/post-purchase/returns/pprtn_.../decide` `{"store_id":"sc_...","decision":"authorise","reason_code":"<snake_case>"}`. Without an approval the answer is 403 `approval_required` with `approval_request_id` (`appr_...`). `decision` may also be `reject` or `escalate`.
3. Approval 1 (second person, signed in as another admin): `GET /admin/ac/approvals?subject_type=return_request&subject_id=pprtn_...` then `POST /admin/ac/approvals/appr_.../decision` `{"decision":"approved","note":"evidence_reviewed","store_id":"sc_..."}`. Notes are fixed codes: `evidence_reviewed`, `requires_follow_up`, `insufficient_evidence`. An approval works once and expires (24 h default).
4. Repeat step 2 with `"approval_id":"appr_..."`. The return becomes `authorised`. Then move it with `POST .../returns/pprtn_.../transition` `{"store_id":"sc_...","to":"in_transit|received|closed|cancelled","reason_code":"..."}`. Refund only after `received`.
5. Create the refund: `POST /admin/ac/post-purchase/refunds` `{"store_id":"sc_...","order_id":"order_...","amount_minor":<cents>,"currency":"eur","reason_code":"customer_return","return_request_id":"pprtn_...","idempotency_key":"<8-128 chars>"}`. Refund reason codes: `customer_return, order_cancelled, not_delivered, damaged, wrong_item, duplicate_charge, goodwill, other`. Return reason codes (customer side): `changed_mind, damaged, defective, wrong_item, not_as_described, late_delivery, other`. The same `idempotency_key` returns the first request, so retries are safe. Goodwill and return shipping are capped at the shipping paid.
6. Execute: `POST /admin/ac/post-purchase/refunds/pprfd_.../execute` `{"store_id":"sc_..."}`. Answer 403 `approval_required` gives `approval_request_id`: approval 2, same as step 3 but `subject_type=refund_request`, decided by a person who did not request the refund. Execute again with `"approval_id":"appr_..."`.
7. Check: `GET .../refunds/pprfd_...` shows `succeeded`; if it stays `pending` or `uncertain` call `.../reconcile` (never re-sends). `failed`: `.../retry` with a fresh approval, or `.../cancel` `{"store_id":"sc_...","reason_code":"admin_cancelled"}`. Other refusals: [troubleshooting.md](troubleshooting.md) "Refunds of returns".

## 5. Stock exceptions
- `inventory_shortage`, `no_eligible_supplier`: nothing can fulfil the line. Contact the customer (needs the usual approval), then refund or wait.
- Supplier outage (sync marked `failing`): stock drops automatically to a safe level or to unavailable and recovers on the first good feed. Steps: [supplier-outage.md](supplier-outage.md), [rollback-playbooks.md](rollback-playbooks.md) section 4.
- Cart refuses with `item_unavailable`: [troubleshooting.md](troubleshooting.md) "Invalid cart".

## 6. Supplier cancel and rejection
- `supplier_rejected`: choose another supplier or refund the customer.
- `supplier_submission_uncertain`: ask the supplier; resolve through reconciliation, never re-send blindly (duplicate supplier orders are SEV1 with a real supplier: [incident-response.md](incident-response.md) 5.2).
- Supplier cancelled lines: refund the cancellation first, then the return of the remaining units ([troubleshooting.md](troubleshooting.md) "Refunds of returns").
- `shipment_delayed`, `tracking_missing`: chase the supplier; supplier readiness in [supplier-readiness.md](supplier-readiness.md).

## 7. Privacy requests (30-day deadline)
1. A request arrives through the contact form or support; it opens a privacy request and escalates to the owner.
2. Verify the requester, start the request, then export with `POST /admin/ac/privacy-requests/:id/export`; erase through the erasure flow. What is kept and why (orders and invoices are kept for legal bookkeeping, 10 years while NL and DE are served) is in [data-retention.md](data-retention.md).
3. Answer within 30 days; the reply is drafted and approved by a person. Known limits of the export are listed in the same file.

## 8. Backup and restore drill
Monthly drill and the real procedure: [backup-restore.md](backup-restore.md) (restore procedure section 4, after-restore reconciliation section 5). Always: contain first with the `global` pause, keep a dump of the broken database, restore into an empty database, verify counts and triggers, start only the backend, re-activate the pause (a restore erases it), reconcile, then lift the pause. Staging commands: [staging-runbook.md](staging-runbook.md) section 10. Restoring live data needs the owner's go-ahead.

## 9. Never do
Never put a live Stripe key anywhere, edit the database by hand, delete ledger rows, orders, payments or invoices, share `ORDER_LINK_SECRET`, or switch on a schedule or feature flag in production outside [go-live-checklist.md](go-live-checklist.md).
