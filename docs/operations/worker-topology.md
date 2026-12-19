# Worker topology (server and worker)

Status: active (B171-04)
Owner: operations

How the backend runs in production, which settings matter, and what was measured. Related: [staging-deployment-design.md](staging-deployment-design.md), [performance-baseline.md](performance-baseline.md).

## Topology
Production runs two instances of the same backend image (ADR-0002):

| Instance | `MEDUSA_WORKER_MODE` | `DISABLE_MEDUSA_ADMIN` | Runs |
|---|---|---|---|
| server | `server` | unset | store, admin and webhook routes; no jobs, no subscribers |
| worker | `worker` | `true` | event subscribers (order creation after a paid webhook, order mails, unreconciled-payment alerts), scheduled jobs, workflow retries |

Both share Postgres and Redis (`REDIS_URL`). With Redis set, `medusa-config.ts` uses `event-bus-redis`, `workflow-engine-redis` and `locking-redis`. `shared` (one process does both) is for local development and tests only. Reference: `docker-compose.staging.yml` (`backend` and `worker`).

**Failure mode to avoid:** a `server` instance without any `worker` instance accepts the paid webhook, but the work after it never runs: no order, no mail, no alert. Always deploy exactly one worker with every server.

## Settings
- `MEDUSA_WORKER_MODE` per table above. Preflight (`python3 scripts/ops/preflight.py <env file>`) warns on `server` (a worker must exist) and on `shared` (not the production layout).
- `PAYMENT_WEBHOOK_DELAY_MS` default 5000: Medusa delays webhook processing by 5 s on purpose, so about 5.5 s is the floor of paid-to-order latency.
- Event bus worker: BullMQ default concurrency (1 job at a time per worker instance). It is configurable through the `event-bus-redis` module option `workerOptions: { concurrency }`; it is NOT changed (see measurements): a higher value lets subscribers for the same order run in parallel, which needs its own concurrency review.

## Measurements (2026-12-19, 4 vCPU container, shared mode, fixtures)
Spec `apps/backend/integration-tests/http/paid-order-latency.spec.ts` (paid webhooks at a steady rate; latency = webhook delivered until the order exists). Run:
`cd apps/backend && LATENCY_PAID_PER_MIN=30 LATENCY_MINUTES=2 LATENCY_P95_MS=60000 TEST_TYPE=integration:http NODE_OPTIONS="--experimental-vm-modules --max-old-space-size=4096" npx jest --runInBand --forceExit integration-tests/http/paid-order-latency.spec.ts` (`LATENCY_REPORT=<file>` writes the numbers).

| paid per minute | orders | p50 | p95 | max |
|---|---|---|---|---|
| 30 (2 min) | 60/60 | 5.6 s | 5.8 s | 5.9 s |
| 90 (1 min) | 90/90 | 5.6 s | 5.8 s | 5.9 s |
| 150 (1 min) | 150/150 | 5.8 s | 7.8 s | 8.2 s |

Conclusion: the paid path alone, even at 5x the target rate, stays far below 60 s. The minutes of lag seen in the B159-10 mixed soak (about 49 paid per minute together with refunds, cancels and supplier orders in four loops) came from the other work competing in one process, not from the paid path. The production split moves that background work off the API process; a mixed run on the real two-instance layout stays a staging measurement (soak-mixed.spec.ts is not in the repo yet). If p95 on staging exceeds 60 s, first check worker CPU and queue depth, then consider `workerOptions.concurrency` with review.
