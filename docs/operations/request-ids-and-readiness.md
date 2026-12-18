# Request ids and readiness (AG-015-10)

Status: proposed
Owner: Backend

Closes two findings of AG-015-03a: structured logs had no request id, and Medusa's `/health` is liveness only. Linked from `observability.md` once AG-015-03a is on main (TODO: add the link then; observability.md is not on main yet).

## Request id

- Middleware `requestIdMiddleware` (`apps/backend/src/lib/request-context/`) runs on every route (`matcher: "/*"` first in `api/middlewares.ts`).
- Response header `X-Request-Id` is always set. An inbound `X-Request-Id` is kept only if it matches `[A-Za-z0-9_.-]{8,64}`; otherwise a UUID is generated, so an inbound header can never put free text into logs.
- The id lives in an `AsyncLocalStorage`; `formatLog` (`src/lib/log`) appends `request_id=<id>` to every structured line written while the request is handled. Outside a request (jobs, subscribers, startup) no `request_id` is added.
- To trace a report: take the `X-Request-Id` from the response (or the client's report) and search the logs for `request_id=<id>`.
- The middleware also sets `req.requestId`, which Medusa's production access log (the JSON `http` line from `@medusajs/framework`, field `request_id`) and its audit log read, so the access log carries the same id. In development Medusa uses a plain text access log without the id.
- Limit: lines written outside `formatLog` and the access log do not carry the id. Context may be lost in code that runs from a stream callback created before the middleware (for example inside the body parser); handler code and everything it awaits keep it.

## GET /ready

`GET /ready` (public, `Cache-Control: no-store`) returns 200 when ready and 503 otherwise:

```json
{ "ready": true, "checks": { "postgres": "ok", "redis": "ok", "queue": "ok" } }
```

| Check | Passes when |
|---|---|
| `postgres` | `select 1` succeeds through Medusa's `PG_CONNECTION` |
| `redis` | `PING` answers within 2 s; `skipped` when `REDIS_URL` is unset (local dev) |
| `queue` | jobs waiting in the event queue (`LLEN RedisEventBusService:events-queue:wait`) are at most `READY_QUEUE_MAX_WAITING` (default 1000); `skipped` without Redis |

Each check times out after 2 s. The body holds only `ok`/`fail`/`skipped` (no hosts, errors or counts) because it is public.

Use `/health` for "is the process alive" (restart decision) and `/ready` for "should it receive traffic / is the pipeline working" (alerting, deploy gates).

## External uptime monitor and deep health (B156-07/08)
- An external uptime checker (any outside service) calls the public `GET /health` only. It answers `OK` and exposes nothing else. `/ready` is also public and returns only up/down per check, but the uptime monitor does not need it.
- `GET /health/deep` is not for outside monitors. It needs the header `x-ac-health-token` equal to `HEALTH_DEEP_TOKEN` (at least 32 random characters, kept in the secret store, never in git). A missing, wrong or short token, or an unset `HEALTH_DEEP_TOKEN`, returns 404 with no database or Redis call.
- Send the token only from the private on-VM probe ([observability.md section 3](observability.md#3-alert-proposal-free-tooling-only)). Never put it in a third-party monitor's config.
- Owner to-do at launch: generate `HEALTH_DEEP_TOKEN` (`openssl rand -hex 32`) and store it as a secret. `scripts/ops/preflight.py` lists it as an optional secret.

Honest limits:
- The queue check measures backlog, not worker liveness: a dead worker shows up only once the backlog passes the limit. A heartbeat is a follow-up.
- The key `RedisEventBusService:events-queue:wait` is read from the code of `@medusajs/event-bus-redis` 2.23.1 (`new Queue("events-queue", { prefix: this.constructor.name })`), not the default `bull:` prefix. Re-check it on every Medusa upgrade (staging: `redis-cli keys 'RedisEventBusService:*'`).
- Tests are unit tests with injected ports; no live Postgres/Redis run was done.
