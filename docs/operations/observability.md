# Observability

Status: proposed
Owner: CEO (AG-015-03a, PROMPT-015 section 95)

What an operator can see today about a running AutoCommerce backend, what is missing, and a proposal for alerts with free tooling only. Diagnosis per symptom: [troubleshooting.md](troubleshooting.md). Responses: [incident-response.md](incident-response.md). Backup monitoring: [backup-restore.md](backup-restore.md) and [staging runbook](staging-runbook.md) section 9.

**Evidence.** The inventory below was read from the code on `main` at `4076b02` (cited files; first written against the wave 1 integration branch, re-checked on `main` after it merged) and from Medusa 2.23.1 in `node_modules`. Nothing runs in production or staging today, so nothing here is observed in operation, and no alert exists yet.

## 1. Inventory: what exists
### Health checks
| Check | Where | What it proves |
|---|---|---|
| `GET /health` → `200 OK` | Medusa `commands/start.js` (built in) | the Node process answers HTTP. **Liveness only**: it does not touch Postgres or Redis |
| Backend image `HEALTHCHECK` | [apps/backend/Dockerfile](../../apps/backend/Dockerfile) (fetch `/health` every 30 s) | same as above |
| Storefront image `HEALTHCHECK` | [apps/storefront/Dockerfile](../../apps/storefront/Dockerfile) (`GET /` < 500) | Next.js renders |
| Postgres `pg_isready`, Redis `redis-cli ping` | [docker-compose.yml](../../docker-compose.yml), [docker-compose.staging.yml](../../docker-compose.staging.yml) | the database and Redis accept connections |
| Backup status | `/srv/autocommerce/backup-status`, marker `BACKUP_FAILED` ([backup.sh](staging/backup.sh), runbook section 9) | last nightly backup ok or failed |
| Supplier health | column `supplier.health` (`healthy`, `degraded`, `failing`, `unknown`), `GET /admin/ac/suppliers/:id`, `/metrics`, `/runs` ([supplier module](../../apps/backend/src/modules/supplier/service.ts)) | per-supplier sync health |

### Logs
- **Format.** AutoCommerce code logs one line per event through `formatLog(scope, event, fields)` ([src/lib/log/index.ts](../../apps/backend/src/lib/log/index.ts)): `[scope] event key=value ...`. Values that do not look like identifiers, and anything shaped like a Stripe key or webhook secret, become `[redacted]`, so payloads, e-mails and secrets cannot be logged by mistake. It writes through Medusa's logger (winston).
- **Scopes and events in use** (grep of `formatLog(` callers):

| Scope | Events | File |
|---|---|---|
| `stripe-webhook` | `webhook.rejected`, `webhook.accepted`, `webhook.duplicate`, `webhook.dedupe_unavailable`, `webhook.lookup_failed`, `payment.orphaned`, `payment.amount_mismatch`, `payment.binding_mismatch` | [stripe-webhook.ts](../../apps/backend/src/api/guards/stripe-webhook.ts) |
| `stripe-checkout` | session and payment events | [stripe-checkout/service.ts](../../apps/backend/src/modules/stripe-checkout/service.ts) |
| `checkout` | `start.created`, `start.reused`, `start.not_reused`, `start.failed`, `start.cart_changed`, `start.price_changed`, `start.price_unstable`, `start.custom_price_refused`, `start.return_url_invalid`, `payment.binding_mismatch`, `attention.emit_failed`, `attention.mark_failed` | [checkout start route](../../apps/backend/src/api/store/ac/checkout/%5Bcart_id%5D/start/route.ts), [cart-binding.ts](../../apps/backend/src/lib/checkout/cart-binding.ts) |
| `order-status` | `payment.unreconciled`, `stripe_unavailable` | [order status route](../../apps/backend/src/api/store/ac/orders/%5Border_ref%5D/status/route.ts) |
| `notifications` | `payment.unreconciled`, `detection.failed`, `detection.truncated` | [notifications/container.ts](../../apps/backend/src/modules/notifications/container.ts), [detect-unreconciled-payments.ts](../../apps/backend/src/jobs/detect-unreconciled-payments.ts) |
| `rate-limit` | `rate_limit.in_memory`, `rate_limit.unavailable` | [rate-limit/index.ts](../../apps/backend/src/lib/rate-limit/index.ts) |
| `supplier_order` | `event.emit_failed`, `exception.open_failed` | [supplier-orders/steps.ts](../../apps/backend/src/workflows/supplier-orders/steps.ts) |
| `supplier-sync` | `supplier_sync.*` (`tick`, `run_finished`, `run_abandoned`, `state_update_failed`, ...), `supplier_http_response`, `supplier_http_failed`, `supplier_http_retry` through `safeLogger` | [orchestrator/run.ts](../../apps/backend/src/lib/supplier/orchestrator/run.ts), [schedule.ts](../../apps/backend/src/lib/supplier/orchestrator/schedule.ts), [http/client.ts](../../apps/backend/src/lib/supplier/http/client.ts) |
| `validation` | `validation_expiry.*` (`sweep`, `sweep_failed`, `check_failed`, per outcome) through `expiryLogger` | [expiry/medusa.ts](../../apps/backend/src/lib/validation/expiry/medusa.ts), [expiry/sweep.ts](../../apps/backend/src/lib/validation/expiry/sweep.ts) |

  Catalogue import ([run.ts](../../apps/backend/src/modules/catalogue-import/lib/run.ts)) and the CLI scripts in `src/scripts/` log plain strings without `formatLog`.
- **HTTP access log.** Medusa logs every request except `/health` with morgan. With `NODE_ENV` not starting with `dev` it writes one JSON line per request with `request_id`, method, path, status, duration, `client_ip` and `user_agent` (Medusa `http/express-loader.js`).
- **Storage.** Docker `json-file` with rotation 5 × 10 MB per container on staging ([docker-compose.staging.yml](../../docker-compose.staging.yml)), `journalctl` for the backup timer. Nothing leaves the VM.

### Correlation ids
| Id | Where it is set | Where it appears |
|---|---|---|
| `request_id` | Medusa sets `req.requestId` from the `x-request-id` header or a random UUID (`medusa/dist/loaders/index.js`) | HTTP access log only |
| `correlation_id` in the business event envelope | `AcEvent` ([src/lib/ops/events.ts](../../apps/backend/src/lib/ops/events.ts), contract 2.4); supplier order events use the order id ([supplier-order/service.ts](../../apps/backend/src/modules/supplier-order/service.ts)), governance events the idempotency key ([governance/service.ts](../../apps/backend/src/modules/governance/service.ts)) | events on the bus |
| `idempotency_key`, `event_id` | every business event, ledger entry, governance reservation | database rows and events |
| Stripe `event_id`, `payment_session_id`, `cart_id`, `order_ref` | webhook and checkout code | log lines above |
| `dedupe_key` | `ops_exception` | one open exception per problem |

### Business-level signals already stored
- **Exceptions** (`ops_exception`, 14 kinds, 4 severities): `GET /admin/ac/exceptions?status=open&severity=critical` is the best single "what is wrong" view today ([contract](../architecture/commerce-operations.md) 4.6).
- **Unreconciled payments:** job `ac-detect-unreconciled-payments` (every 5 min) and subscriber `ac.payment.unreconciled` send one operator notification per payment session ([order-notifications.md](../architecture/order-notifications.md) section 2).
- **Notification retries:** `ac-notification-retries` (every minute) with backoff. `ac-notification-recovery` (*/10) writes the missing dispatch row of any customer mail (order confirmation, shipped, cancelled, refund, return, privacy) whose event or emit was lost, for state 5 min to 48 h old (`notification.recovered_missing`, B140-05/05b); a shipment created with `no_notification` gets a `skipped` row so it is never recovered. A retry after a sender crash first reads Medusa's record of the previous attempt: `success` marks the row sent without a second mail (`notification.sent_previous_attempt`), `pending` is resent and logged (`notification.resend_after_unknown`).
- **Governance:** active pauses, `uncertain` reservations, `budget_overrun` exceptions (admin routes in [incident-response.md](incident-response.md) section 3).
- **Reconciliation runs and discrepancies** (`POST /admin/ac/finance/reconciliations`).
- **Scheduled jobs:** `ac-detect-unreconciled-payments` and `ac-supplier-sync-scheduler` (*/5), `ac-validation-expiry` (*/10), `ac-notification-retries` (every minute), in [src/jobs/](../../apps/backend/src/jobs/README.md).

## 2. Gaps
| # | Gap | Impact | Proposed fix | Owner of the fix |
|---|---|---|---|---|
| G1 | Closed on wave 2c: public `GET /ready` (AG-015-10) checks Postgres `select 1`, Redis `PING` and the event queue backlog with short timeouts; per-IP limit `READY_RATE_LIMIT` (default 60, fails open), single flight and a 2 s result cache (AG-015-21) | | | |
| G2 | No external alert of any kind; a failure is seen only when someone looks | silent outages, silent backup failures | section 3 | owner decision for the channel |
| G3 | App log lines do not carry `request_id`, and Medusa accepts any client `x-request-id` | cannot join an app event to its HTTP request except by time; a client can inject a misleading id | pass `req.requestId` into `formatLog` fields from routes; cap and pattern-check incoming ids or always generate | backend |
| G4 | Production HTTP access log contains `client_ip` and `user_agent` | personal data in logs, against "no personal data in logs" ([security baseline](../security/security-baseline.md)) unless justified | **decided 2026-12-12: keep at most 14 days** (see [data-retention.md](data-retention.md)); enforce by log rotation/age on the VM; anonymising the fields is optional later | ops |
| G5 | No metrics (request rate, error rate, latency percentiles, queue depth) | SLOs cannot be measured | derive from the JSON access log with a small stdlib script on the VM first; no metrics stack until volume needs it | CEO |
| G6 | Event-bus jobs are removed on failure (`removeOnFail: true`, [medusa-config.ts](../../apps/backend/medusa-config.ts)) | a failed subscriber leaves only a log line | count `error` log lines per subscriber in the probe (section 3); keep the setting (it protects Redis memory) | CEO |
| G7 | No queue or workflow monitoring (BullMQ depth, stuck `workflow_execution` rows) | stuck work unnoticed | probe: `select state, count(*) from workflow_execution where updated_at < now() - interval '30 min' group by state` | CEO |
| G8 | Catalogue import and the CLI scripts log free-text strings, not `formatLog` | harder to grep, small risk of logging a value that should be redacted | migrate when those files are next touched | owning packages |
| G9 | No incident history store | incidents only in risk entries and chat | incident register with the owner control centre (planned) | PROMPT-015 |

## 3. Alert proposal (free tooling only)
The staging design keeps the VM private (SSH tunnel only, [staging runbook](staging-runbook.md) section 2), so an outside uptime checker cannot reach it. Alerts therefore go **outbound from the VM**.

**Probe.** A systemd timer on the VM runs a small stdlib script every 5 minutes (to be written with the deployment prompt, under `scripts/ops/`) that checks:

| Rule | Condition | Severity |
|---|---|---|
| backend down | `/health` not 200 twice in a row | SEV1 |
| not ready | `pg_isready` or Redis `PING` fails (until G1 adds a route) | SEV1 |
| backup failed | `BACKUP_FAILED` exists, or `backup-status` older than 26 h | SEV2 |
| critical exception | any open `ops_exception` with severity `critical` | SEV1 |
| exception backlog | more than 20 open exceptions, or any open longer than 24 h | SEV3 |
| unreconciled payment | a new `[notifications] payment.unreconciled` line | SEV2 |
| webhook signature failures | more than 5 `webhook.rejected` in 15 min | SEV2 |
| held stock feed | any `supplier_stock_hold` with status `open` (log `[supplier-sync] supplier_stock_mass_zero_held`, B130-08); an admin reviews `GET /admin/ac/suppliers/stock-holds` | SEV2 |
| uncertain spend | any governance reservation in state `uncertain` | SEV2 |
| stuck work | `workflow_execution` not done for more than 30 min (G7) | SEV3 |
| disk | root filesystem over 85 % | SEV2 |

**Delivery.** A dead-man's switch: the probe pings a heartbeat URL when every rule passes and a `/fail` URL with the rule name when one fails; the service e-mails the owner when a ping fails or stops arriving (which also catches a dead VM). Candidate: Healthchecks.io, whose hosted "Hobbyist" plan is listed as free for 20 checks ([pricing](https://healthchecks.io/pricing), [Toolradar summary](https://toolradar.com/tools/healthchecks-io/pricing); not re-read from the official plan table on 2026-12-11, GUESS until the owner checks at sign-up). It is open source, so it can be self-hosted later. The owner chooses the channel (it needs an account and the owner's e-mail); alternatives are a self-hosted ntfy or a GitHub Actions cron once a public `/health` exists.

**No alert floods** (owner prompt section 95): one alert per rule per state change (fail, then recovered), a repeat at most every 6 h while a rule stays failing, and one daily summary of SEV3 rules instead of one message each. The probe keeps its last state in a small file on the VM.

**Proposed service objectives** (single VM, first stores, GUESS until real traffic): backend availability 99 % per month measured by the probe; checkout start p95 under 1.5 s (the [performance baseline](performance-baseline.md) measures CI numbers well below that); webhook-to-order under 60 s for card payments; nightly backup success 100 % with a restore drill every month.

## 4. Alerting module (AG-015-21)
Code: [apps/backend/src/lib/alerts](../../apps/backend/src/lib/alerts/index.ts) (pure rules, engine, sinks), `medusa.ts` (signal collection and cache-backed state), job `ac-alerts` (every 5 min), route `GET /admin/ac/alerts` and the "Active alerts" section on the control-centre overview. Evidence: 12 unit tests and the HTTP integration test `integration-tests/http/alerts.spec.ts` (a governance pause reaches the banner route and the mock owner outbox once, and clears when lifted); nothing is sent to a real address.

| Rule | Fires when | Severity |
|---|---|---|
| `backend_down` | `/ready` failed 2 or more times in a row | SEV1 |
| `job_failures` (per job) | 3 or more failures in the window | SEV2 |
| `payment_refund_exceptions` (payment, refund) | any open high/critical exception of that group | SEV1 |
| `reconciliation_mismatch` | any open discrepancy | SEV2 |
| `support_backlog` | 20 or more open tickets, or the oldest open 24 h or more | SEV3 |
| `governance_pause` (per scope) | a pause is active | SEV2 |

**Dedupe and rate limit.** One alert per rule and key when it starts firing, a repeat at most every 6 h while it persists, one "recovered" when it clears. Alert state sits behind `AlertStateStore` (in-memory implementation provided; a persistent one is needed before the job runs in more than one process). A sink that throws never blocks the others; if all sinks fail, state is not advanced and the next pass retries. If some sinks fail while another delivered (the banner always does), the failed sinks are owed the alert and retried every pass with the same alert time, so the same mail idempotency key, until delivered or recovered (B140-05). The alert time is recorded as an intent outside the pass transaction before delivery and reused if the pass crashes before commit, so the same mail key is used (no duplicate owner mail); the webhook carries the same key in an `idempotency-key` header (B140-05b).

**Signals.** The job reads: a database `select 1` (consecutive failures counted; a fully dead process cannot report itself, so the external probe in section 3 stays the real "backend down" check), job failures (recorded by `recordJobFailure`, wired so far only into `ac-detect-unreconciled-payments`), open `payment_uncertain`, `refund_failed` and `reconciliation_discrepancy` exceptions per store, open support cases (new, open, escalated, waiting_internal) with the age of the oldest, and active governance pauses.

**Sinks.** Banner (cache), owner e-mail (SEV1 and SEV2 only, template `ops-alert`, through Medusa's notification module, so test mode uses the mock outbox) when `OWNER_ALERT_EMAIL` is set, and `WebhookSink`, disabled unless `ALERT_WEBHOOK_ENABLED=true` and an `https://` `ALERT_WEBHOOK_URL`. Alerts carry rule ids, counts and opaque ids only, no personal data.

**Weekly owner digest (AG-015-32).** Job `ac-owner-digest` (hourly; first send Mondays 06:00 UTC, later runs retry an unsent week; a send whose outcome is unknown is never repeated and logs `owner_digest.uncertain`, B140-05), off unless `OWNER_DIGEST_SCHEDULE=on`. It mails the owner (`OWNER_DIGEST_EMAIL`, else `OWNER_ALERT_EMAIL`; none set: it logs `no_recipient` and sends nothing) the last complete Monday to Sunday week per store: revenue and contribution per market (measurement report builder, AG-008), refunds and chargebacks (finance ledger), open ops exceptions, support cases escalated versus auto-handled, pending approvals, plus active alerts and pause states. Template `owner-digest`; one mail per week (idempotency key is the week start). A source that fails is listed as unavailable, never shown as zero. Counts and totals only, no personal data. Amounts are minor units shown as EUR; ledger and support use UTC day bounds, the measurement uses Amsterdam days (a few hours of overlap at the edges). Dev and test use the mock outbox or Mailpit; no real sends.

**State.** Alert state, the banner list, the readiness counter and job failures sit in Postgres (tables `ops_alert_kv` and `ops_job_failure`, ops-exception module; AG-015-23), so dedupe and the banner survive restarts and are shared between server and worker without Redis. Every scheduled job records a failure in its catch block through `recordJobFailure`; rows are pruned on write (one-hour window, at most 100 per job). The alert pass runs under a Postgres advisory lock, so concurrent passes in several processes alert once.

**Open follow-ups.** The external outbound probe.
See also the [launch-week alert dry run](launch-week-alerts.md) (which signals page the owner, with test and runbook gaps).

## Change log
- 2026-12-11 PROMPT-015 AG-015-03a: created; inventory of health checks, logs and correlation ids with file references, gaps G1-G9, outbound alert proposal with free tooling and anti-flood rules, proposed SLOs.
- 2026-12-11 AG-015-03a review fixes (IR-W2-04): `supplier-sync` and `validation` log scopes added, G8 narrowed to catalogue import and scripts (L1); evidence re-checked on `main` 4076b02 (L4).
- 2026-12-12 AG-015-21: alerting module (rules, dedupe, sinks), job, banner route and control-centre section, section 4.
- 2026-12-12 B130-08: probe rule "held stock feed" (`stock_mass_zero`).
