# Incident response

Status: proposed
Owner: CEO (AG-015-03a, PROMPT-015 section 97)

What to do when something goes wrong in a running AutoCommerce environment: severities, who decides, the controls that exist today, and first steps per incident type. It extends the five-step rule in the [security baseline](../security/security-baseline.md#incident-response) (stop the harm, tell the owner, keep evidence, rotate, write it up) and links to [troubleshooting.md](troubleshooting.md) for technical diagnosis, [backup-restore.md](backup-restore.md) for data recovery and [observability.md](observability.md) for detection.

**Current state (2026-12-11).** No production or staging server exists, no real customer, payment, supplier or ad account is live, and every external connector is a simulation or mock. These procedures are written against the code on `main` at `4076b02` and are **not yet exercised in a live incident**. Controls marked **planned** do not exist yet; do not rely on them.

## 1. Severities
| Sev | Meaning | Examples | Response |
|---|---|---|---|
| SEV1 | Money, customer data or legal exposure happening now, or the shop is down for everyone | personal data visible to another store or customer; duplicate real supplier orders being placed; live key exposed; payments captured without orders at scale | Contain at once (pause or stop), tell the owner immediately, work until contained |
| SEV2 | Harm is likely or limited, or a core flow is broken for some customers | webhooks failing; one wrong price live; supplier outage blocking fulfilment; backups failing | Contain within the hour, tell the owner the same day |
| SEV3 | Degraded, no customer or money impact yet | one job failing; slow responses; an exception backlog growing | Fix in normal work, mention in the next report |

When in doubt pick the higher severity. Severity can be lowered after containment, never to skip containment.

## 2. Roles and who decides
| Role | Who | May do | May not do |
|---|---|---|---|
| Owner | the person who owns the business | every decision: refunds, customer and authority communication, lifting pauses on live effects, production changes, restores of live data, rotating keys in third-party consoles | |
| Admin user | a signed-in Medusa admin user (today only the owner) | activate and lift pauses, decide approvals, resolve exceptions and reservations through the admin routes | |
| Development CEO | the Claude session the owner talks to ([CLAUDE.md](../../CLAUDE.md)) | diagnose from logs and the repository, activate a pause **when the owner has given it access**, propose the fix, write the post-incident review | lift a pause, refund, message customers, touch production or a third-party console without the owner's go-ahead |
| System and agent actors | jobs, workflows, runtime agents | activate a pause (stopping is always allowed, [commerce-operations.md](../architecture/commerce-operations.md) section 6.5), open exceptions | lift a pause, decide an approval, change a budget limit |

Decision routes reject API keys with 403: only a signed-in user can pause over HTTP, lift or decide. Claude sessions have no production access today.

## 3. Controls that exist
### Pause switches (real)
Module `governance`, routes in [`src/api/admin/ac/governance/pauses/`](../../apps/backend/src/api/admin/ac/governance/pauses/route.ts):
- `GET /admin/ac/governance/pauses?active_only=true` lists active pauses (`history=true` for the log).
- `POST /admin/ac/governance/pauses` `{"scope": "...", "target": "...", "reason": "..."}` activates one (admin user, 201).
- `POST /admin/ac/governance/pauses/lift` with the same body lifts it (admin user only).

Scopes: `global`, `store` (target = store id), `agent` (target = agent id), `action_category`, `supplier_orders`, `advertising`, `price_changes`, `publication`, `customer_messages`. A pause stops new `GovernancePort.authorize` calls within 5 s; anything already sent outside is not recalled.

Authenticate as an admin user, never with an API key:
```
TOKEN=$(curl -s -X POST localhost:9000/auth/user/emailpass -H 'content-type: application/json' \
  -d '{"email":"<admin email>","password":"<typed, not pasted into chat>"}' | jq -r .token)
curl -s -X POST localhost:9000/admin/ac/governance/pauses -H "authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' -d '{"scope":"global","reason":"incident INC-<date>-1"}'
```

**What a pause stops today.** Only code that calls `authorize` is stopped. On `main` at `4076b02` that is supplier order submission (`supplier_order.submit`, [flows.ts](../../apps/backend/src/workflows/supplier-orders/flows.ts)) and market activation (`market.activate`). The scopes `price_changes`, `publication`, `advertising` and `customer_messages` are recorded and checked, but the price, publication, campaign and message paths that would call `authorize` are **planned** (PROMPT-012..014 wave 2). Until then: PROMPT-007 publication, order confirmation e-mails and checkout are **not** stopped by any pause. Stopping them means stopping the process (below).

### Other real controls
| Control | Route or command | Use |
|---|---|---|
| Supplier pause | `POST /admin/ac/suppliers/:id/status {"status":"paused"}` (or `disabled`) | stop syncs from one supplier |
| Supplier order state | `GET /admin/ac/supplier-orders?store_id=&order_id=`, `GET /admin/ac/supplier-orders/orders/:order_id/trace?store_id=`, `POST .../:id/reconcile`, `POST .../:id/reset` | inspect, resolve an uncertain submission, move `blocked_by_policy` back to draft |
| Exceptions | `GET /admin/ac/exceptions?store_id&status&kind&severity`, `POST /admin/ac/exceptions/:id/note`, `/resolve`, `/dismiss` | the work queue for every detected problem |
| Governance reservations | `GET /admin/ac/governance/reservations`, `POST .../:id/resolve` | settle an `uncertain` spend |
| Approvals | `GET /admin/ac/governance/approvals`, `POST .../:id/decide`, `/cancel` | approve or reject a held action |
| Finance | `GET /admin/ac/finance/entries`, `entries.csv`, `POST /admin/ac/finance/reconciliations` | ledger evidence, reconciliation run |
| Stop everything | `docker compose -f docker-compose.staging.yml stop backend worker storefront` | last resort; the storefront shows its error state, no data is lost |
| Live-key guard | backend refuses to start with a `sk_live_` key | by design, do not bypass |

**Planned** (not built): owner control centre in Medusa admin (PROMPT-015), price rollback and price proposal routes (PROMPT-012 wave 2), campaign pause through ad adapters (PROMPT-013 wave 2), store `paused` status in the store registry (PROMPT-014 wave 2), refund execution (R-041, owner decision).

## 4. Every incident: the same frame
1. **Detect**: alert, exception, log line or a person's report ([observability.md](observability.md)). Open an incident note `INC-YYYYMMDD-N` (where: see section 6).
2. **Contain**: the narrowest pause that stops the harm; `global` if unsure. Stop processes if no pause covers it.
3. **Tell the owner**: SEV1 immediately, SEV2 the same day, in the Claude project or directly. No secrets, personal data or webhook payloads in the message; ids only.
4. **Keep evidence**: logs, the incident's ids, a `pg_dump -Fc` before any data repair. Never delete rows, exceptions, ledger entries or logs to "clean up"; the ledger and event tables refuse it by design.
5. **Recover**: the type-specific steps below.
6. **Verify**: the check named in each type, then lift the pause (admin user).
7. **Communicate**: customers, suppliers, payment provider or authority only through the owner.
8. **Review**: section 6.

## 5. Procedures by type
Command-level playbooks for a failed deploy, a bad migration, a Stripe webhook outage and a supplier feed outage: [rollback-playbooks.md](rollback-playbooks.md).

### 5.1 Payment webhook failures (SEV2; SEV1 if captures without orders pile up)
- **Detect:** `[stripe-webhook] webhook.rejected reason=invalid_signature`, `webhook.dedupe_unavailable`, `webhook.lookup_failed`, `payment.amount_mismatch`, `payment.orphaned` log lines ([stripe-webhook.ts](../../apps/backend/src/api/guards/stripe-webhook.ts)); `[notifications] payment.unreconciled` and the operator e-mail from `ac-detect-unreconciled-payments` (every 5 min) or the `ac.payment.unreconciled` subscriber; Stripe dashboard showing failed deliveries; exceptions of kind `payment_uncertain`.
- **Contain:** nothing to pause: the webhook only records payments. If signatures fail for every event, check `STRIPE_WEBHOOK_SECRET` before anything else. Never mark a payment paid by hand.
- **Recover:** [troubleshooting.md, Webhook delivery failure](troubleshooting.md#webhook-delivery-failure) and [Order creation failure](troubleshooting.md#order-creation-failure). Resend events from Stripe; processing is idempotent (`processed_stripe_event`).
- **Verify:** every affected cart has an order or a recorded refund decision; `ac-detect-unreconciled-payments` raises no new alert for an hour; a reconciliation run shows no `capture_ref_mismatch`.
- **Responsible:** CEO diagnoses, owner decides refunds (refunds only by the owner, R-041).

### 5.2 Duplicate supplier orders (SEV1 with a real supplier, SEV3 in simulation)
- **Detect:** two supplier orders for the same order and item in `GET /admin/ac/supplier-orders?order_id=`; exceptions `supplier_submission_uncertain` or `reconciliation_discrepancy` (`supplier_cost_*`); the supplier reports it.
- **Contain:** `POST /admin/ac/governance/pauses {"scope":"supplier_orders"}` (stops every new submission within 5 s), or `store` for one store. Pause the supplier (`/suppliers/:id/status paused`) if its sync is involved.
- **Recover:** `GET /admin/ac/supplier-orders/orders/:order_id/trace?store_id=` shows every submission, its governance key and outcome. Resolve uncertain submissions with `/reconcile` after checking the supplier's own records. Cancellation at the supplier is an external action: the owner does it (or approves `supplier_order.cancel` once that path exists, **planned**). Settle governance reservations (`/governance/reservations/:id/resolve`).
- **Verify:** one supplier order per order line at the supplier and locally; reservations confirmed or released; no open `supplier_submission_uncertain` for the order.
- **Responsible:** owner for anything at the supplier; CEO for diagnosis and the regression test.

### 5.3 Wrong prices (SEV2; SEV1 if many orders at a loss or a price the shop must honour)
- **Detect:** owner or customer report; checkout logs `[checkout] start.price_changed`, `start.price_unstable`, `start.custom_price_refused` ([checkout start route](../../apps/backend/src/api/store/ac/checkout/%5Bcart_id%5D/start/route.ts)); margin drop in PROMPT-008 reports.
- **Contain:** prices are backend-authoritative: checkout recomputes from Medusa prices and refuses custom prices, so the fix is in Medusa's price data. Activate `price_changes` (useful once price apply goes through governance, **planned**). If a product sells at a wrong price, unpublish it or remove it from the sales channel in Medusa admin, or stop the storefront.
- **Recover:** correct the price in Medusa admin; list orders placed at the wrong price (`GET /admin/ac/finance/entries`, Medusa orders) for the owner to decide on honouring, cancelling or refunding.
- **Verify:** `GET /store/products?handle=` returns the corrected price in each region; a test cart's checkout start succeeds without `price_changed`.
- **Responsible:** owner decides per affected order and on customer communication.

### 5.4 Data leak between stores (SEV1)
- **Detect:** a person sees another store's data; an admin route returns rows with a different `store_id` than asked; a support case shows another store's order. Store-scoped routes take `store_id` (query or body; support uses the `x-ac-store-id` header) and answer 404 for another store's record by design.
- **Contain:** `POST /admin/ac/governance/pauses {"scope":"global"}`; if customer-facing (storefront or e-mail), stop `storefront` and `worker` too. Revoke the publishable key of the affected sales channel in Medusa admin if the leak is through the Store API.
- **Recover:** find the code path (route, query filter), fix it with a test that proves another store's record gives 404, deploy after review. Keep logs and a database dump as evidence.
- **Verify:** the new test plus the existing cross-store tests pass; manual check with two synthetic stores.
- **Communication:** a leak of personal data is a possible GDPR breach with a 72-hour authority notification duty for the controller (the owner). The owner decides on notifying the authority and customers; the CEO prepares the facts (what, when, which records, ids only).

### 5.5 Governance pause active or governance misbehaving (SEV2)
- **Detect:** supplier orders stuck in `blocked_by_policy` with exceptions `governance_denied`; `authorize` reasons `paused`, `budget_missing`, `budget_exceeded`, `stale_data`; `GET /admin/ac/governance/pauses?active_only=true`.
- **Contain:** if governance allows something it should not (an "AI permission failure"): `global` pause, then investigate. If it denies everything: that is safe; do not lift a pause to "get things moving" without knowing why it was set (`history=true` shows who and why).
- **Recover:** fix the cause (budget, autonomy setting with its `decision_ref`, stale data), lift the pause (admin user), then move blocked supplier orders back with `POST /admin/ac/supplier-orders/:id/reset` so the next attempt gets a new claim and a new governance key.
- **Verify:** `POST /admin/ac/governance/evaluate` gives the expected decision for the action; one simulated submission passes end to end.

### 5.6 Other types (short)
| Type | Detect | Contain | Recover and verify | Decides |
|---|---|---|---|---|
| Supplier outage | supplier `health` `failing`, sync run errors, `supplier_rejected` exceptions | supplier `paused`; `supplier_orders` pause if submissions fail | wait, or route to another eligible supplier ([contract](../architecture/commerce-operations.md) section 4.2); reconcile uncertain submissions | owner for customer delays |
| Database failure | `/health` fails, `ECONNREFUSED`/`KnexTimeoutError` | stop backend and worker | [troubleshooting.md, Database unavailable](troubleshooting.md#database-unavailable); restore only if data is lost ([backup-restore.md](backup-restore.md) section 4). A restore erases pauses set after the snapshot, the containment pause included: start only `backend`, re-activate `global` and confirm it before starting `worker` | owner for a restore of live data |
| Data corruption | reconciliation discrepancies, impossible states, a fingerprint mismatch | `global` pause; dump the database as evidence | repair with a reviewed migration or restore + section 5 of backup-restore.md (after a restore, re-activate `global` with only `backend` running, confirm it, then start `worker`); never edit ledger rows (append a `correction` entry instead) | owner |
| Credential exposure | gitleaks CI job, a key in a log or chat | revoke and rotate at the provider at once; `global` pause if it can spend money | rotate every copy; check provider logs for use; [security baseline](../security/security-baseline.md) | owner (provider consoles) |
| Advertising overspend | `budget_overrun` exception, reservation `uncertain` | `advertising` pause; pause campaigns at the provider | only mock adapters exist today; real path **planned** | owner |
| Incorrect publication | wrong product visible on a storefront | unpublish in Medusa admin or remove from the sales channel; `publication` pause once wired (**planned**) | correct and re-publish through the normal review | owner |
| AI permission failure | an agent action allowed outside its catalogue entry; `ai.invoke` used | `agent` pause for that agent, or `global` | no AI model is called today (EUR 0); fix the catalogue or policy with a test | owner |
| Queue failure | events not processed, workflows stuck, Redis errors | stop worker; fix Redis | [troubleshooting.md, Redis unavailable](troubleshooting.md#redis-unavailable); sweep jobs and reconciliation catch missed events (backup-restore.md section 1). Failed event-bus jobs are removed (`removeOnFail: true`), so the log line is the only evidence: copy it into the incident note | CEO |
| Online withdrawal not fully handled | `withdrawal` exception (severity high): no return opened, or acknowledgement e-mail paused/failed | none; the statement is already received | within 24 h: open the return in admin if missing and send the customer the withdrawal acknowledgement by hand (content + received_at from the exception evidence); resolve the exception. The 14-day refund clock runs from receipt | operations |
| Storefront outage | uptime check, `GET /` not 200 | none needed for data | [troubleshooting.md, Storefront cannot reach the backend](troubleshooting.md#storefront-cannot-reach-the-backend); roll back the release (staging runbook section 7) | CEO |

## 6. Records and post-incident review
- Record SEV1 and SEV2 as a risk entry in [risks.md](../org/registers/risks.md) with the incident id (security baseline step 5); a dedicated incident register is **planned** with the owner control centre.
- Within 5 working days after a SEV1 or SEV2: timeline (UTC), detection gap, root cause, what contained it, what was lost, the regression test added, and changes to this document. Blameless; ids only, no personal data.
- Review this document after every SEV1/SEV2 and when wave 2 turns a **planned** control into a real one.

## Change log
- 2026-12-11 PROMPT-015 AG-015-03a: created; severities, roles, real and planned controls, procedures for the five brief types and the remaining PROMPT-015 section 97 types.
- 2026-12-11 AG-015-03a review fixes (IR-W2-04): restore re-activates the `global` pause before the worker starts (H1); code references moved to `main` 4076b02 (L4).
- 2026-12-12 B124-06: link to the rollback playbooks.
