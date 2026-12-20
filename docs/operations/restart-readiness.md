# Restart and readiness

Status: draft (B183-04, evidence-classified: static checks plus code reading; no live restart was run)
Owner: ops

## Health vs readiness
- `/health` (container healthcheck): process alive; failure means restart. See `docker-compose.staging.yml`.
- `/ready` (`apps/backend/src/api/ready`): Postgres, Redis and event queue backlog; failure means no traffic and alert. Details: [request-ids-and-readiness.md](request-ids-and-readiness.md). Never use `/ready` as the restart probe: a Redis blip would restart a healthy backend.

## Graceful shutdown
Node containers run with `init: true` (SIGTERM forwarded) and `stop_grace_period: 30s`. Postgres gets 60s, Redis 30s. Deploy order: stop `worker` last, `server` first, so a paid webhook accepted just before the stop still has a worker for the order creation that follows it.

## No lost order across a restart
- A Stripe webhook is claimed by its event id (primary key in `processed_stripe_event`): a re-delivery after a restart is a no-op, an undelivered one is retried by Stripe.
- Medusa delays webhook processing by `PAYMENT_WEBHOOK_DELAY_MS` (5s); queued events live in Redis, so they survive a backend restart as long as Redis keeps its AOF (see compose).
- Known gap (not tested live): a SIGKILL after Stripe got 200 but before the queue job ran relies on Redis AOF and on the unreconciled-payment alert job (`detect-unreconciled`, every 5 min) as the net.

## Scheduled jobs after a restart
Jobs take a cross-process lease (`order_ops_job_lease`, TTL 5 min) and release it in `finally`. A crashed worker leaves the lease until it expires; another run may take it over only after `lease_until` passed, so there is no double run and at most a 5 minute pause. Jobs are idempotent with row-level claims (see capsule `jobs_schedule`).

## Check
`python3 scripts/ops/restart_readiness_check.py` (also `scripts/tests/test_restart_readiness.py`). Not covered: a live kill test on staging (suggested follow-up: `docker kill -s SIGTERM` the server during a mock paid webhook and assert one order).
