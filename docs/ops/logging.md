# Logging and request ids

Status: authoritative
Owner: platform
Topic: log line format and request-id correlation (B138-04)

## Request id

Every HTTP request gets one id ([request-context](../../apps/backend/src/lib/request-context/index.ts), wired for `/*` in `apps/backend/src/api/middlewares.ts`).

- An inbound `X-Request-Id` is kept only if it matches `[A-Za-z0-9_.-]{8,64}`; otherwise a new UUID is generated.
- The response header `X-Request-Id` always carries it.
- Every error response (status 400 or higher, JSON object body) carries it as `request_id`, unless the body already has one. Success bodies are unchanged.
- Every `formatLog` line written while the request is handled ends with `request_id=<id>`.
- Medusa's production access log (JSON, `level: "http"`) has it as `request_id`.
- An owner exception (`ops_exception`) opened during the request records it in `evidence.request_id`. Exceptions opened by jobs or subscribers have no request id.

A buyer or the owner can quote the id from an error message or the header; an agent then finds every line of that request with `logq.py --id`.

## Line format

`formatLog(scope, event, fields)` ([log](../../apps/backend/src/lib/log/index.ts)) writes one line:

```
[scope] event key=value key=value request_id=<id>
```

- Values must look like identifiers (`[A-Za-z0-9_.:-]{1,120}`); anything else, and anything that looks like a Stripe key or webhook secret, is written as `[redacted]`. E-mail addresses, names and payloads therefore never reach the log.
- In production Medusa's logger wraps the line as JSON: `{"level":"warn","message":"[checkout] start.buyer_velocity request_id=...","timestamp":"..."}`. In development the plain line is printed.
- Access log lines are JSON with `level: "http"`, `request_id`, `method`, `path`, `status`, `duration` (milliseconds).

## Querying logs: scripts/org/logq.py

Standard library only; reads files or stdin; exit 1 when nothing matches.

```
python3 scripts/org/logq.py backend.log --id req-abcdef12        # all lines of one request, access log included
python3 scripts/org/logq.py backend.log --event 'start.*' --count  # how many checkout-start events
python3 scripts/org/logq.py backend.log --scope post-purchase --level error --json
docker logs backend 2>&1 | python3 scripts/org/logq.py --id <id>
```

Output is one compact line per match (`timestamp level [scope] event fields`, without the repeated request id) or JSON objects with `--json`. Agents should use it instead of reading whole log files (token rules).
