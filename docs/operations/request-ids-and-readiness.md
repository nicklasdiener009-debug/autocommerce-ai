# Request ids and readiness (AG-015-10)

Status: proposed
Owner: Backend

Closes two findings of AG-015-03a: structured logs had no request id, and Medusa's `/health` is liveness only. Meant to be linked from `observability.md` (on the AG-015-03a branch; not on main yet, so this page stands alone to avoid a merge conflict).

## Request id

- Middleware `requestIdMiddleware` (`apps/backend/src/lib/request-context/`) runs on every route (`matcher: "/*"` first in `api/middlewares.ts`).
- Response header `X-Request-Id` is always set. An inbound `X-Request-Id` is kept only if it matches `[A-Za-z0-9_.-]{8,64}`; otherwise a UUID is generated, so an inbound header can never put free text into logs.
- The id lives in an `AsyncLocalStorage`; `formatLog` (`src/lib/log`) appends `request_id=<id>` to every structured line written while the request is handled. Outside a request (jobs, subscribers, startup) no `request_id` is added.
- To trace a report: take the `X-Request-Id` from the response (or the client's report) and search the logs for `request_id=<id>`.
- Limit: Medusa's own access log and lines written outside `formatLog` do not carry the id. Context may be lost in code that runs from a stream callback created before the middleware (for example inside the body parser); handler code and everything it awaits keep it.

## GET /ready

`GET /ready` (public, `Cache-Control: no-store`) returns 200 when ready and 503 otherwise:

```json
{ "ready": true, "checks": { "postgres": "ok", "redis": "ok", "queue": "ok" } }
```

| Check | Passes when |
|---|---|
| `postgres` | `select 1` succeeds through Medusa's `PG_CONNECTION` |
| `redis` | `PING` answers within 2 s; `skipped` when `REDIS_URL` is unset (local dev) |
| `queue` | jobs waiting in the event queue (`LLEN bull:events-queue:wait`) are at most `READY_QUEUE_MAX_WAITING` (default 1000); `skipped` without Redis |

Each check times out after 2 s. The body holds only `ok`/`fail`/`skipped` (no hosts, errors or counts) because it is public.

Use `/health` for "is the process alive" (restart decision) and `/ready` for "should it receive traffic / is the pipeline working" (alerting, deploy gates).

Honest limits:
- The queue check measures backlog, not worker liveness: a dead worker shows up only once the backlog passes the limit. A heartbeat is a follow-up.
- The key `bull:events-queue:wait` is a GUESS from Medusa's event-bus-redis defaults; confirm on staging with `redis-cli keys 'bull:*'` before relying on it.
- Tests are unit tests with injected ports; no live Postgres/Redis run was done.
