# Log privacy

Status: active (code) / staging config unvalidated
Owner: CEO (AG-015-05)

Rule: no raw visitor IP address, e-mail address or user agent is stored in a log, a counter or an error report ([security baseline](../security/security-baseline.md)). This closes gap G4 of the observability proposal (`observability.md` on the AG-015-03a branch; once that is merged, mark G4 as fixed by this document).

## Where addresses appeared and what changed
| Sink | Before | Now |
|---|---|---|
| Medusa HTTP access log (production JSON line) | `client_ip` = full address, `user_agent` = full string, `referrer` = full URL | [install.ts](../../apps/backend/src/lib/privacy/install.ts), called from `medusa-config.ts` before the server starts. It patches the framework's own `express` and `morgan`, so it holds on every path (CORS and auth 401, 404, error handler), which a route middleware cannot reach: `client_ip` is the /24 or /48 prefix, `user_agent` is `redacted`, `referrer` is the origin only |
| Rate-limit counters in Redis (60 s window) | unkeyed SHA-256 of the address, guessable by hashing all IPv4 addresses | HMAC-SHA-256 under a key derived from `LOG_HASH_SECRET` and the UTC day ([privacy/index.ts](../../apps/backend/src/lib/privacy/index.ts) `dailyKeyedHash`); useless after 00:00 UTC |
| Caddy staging access log | remote IP, port, `X-Forwarded-For`, `User-Agent`, `Referer` in clear | `Caddyfile.staging` filter: IPs masked to /24 and /48, port and those headers deleted; query values `k` (order-status link token, AG-016-05) and `token` (newsletter link) replaced by `REDACTED` |
| Application log lines | already safe: `formatLog` replaces any non-identifier value | unchanged; `redactPersonalText` added for free text (e-mail, IP, user agent) |
| Business events and measurement | `ip` and `user_agent` keys are refused ([events.ts](../../apps/backend/src/lib/ops/events.ts)); measurement events carry neither | unchanged |

Rate limiting still counts the real client address (`clientIpKey` reads the socket and `X-Forwarded-For`, never `req.ip`), so limits behave as before.

The /24 (or /48) that the access log records comes from `req.ip`. Behind the trusted proxy (Caddy) Express resolves `req.ip` from `X-Forwarded-For` only when `trust proxy` is configured for it; without that setting the logged prefix would be the proxy's own address. Check that setting when the proxy layout changes.

Free text that can carry customer data goes through `redactPersonalText` before it is logged (today: the catalogue import report summary). Any new log call that includes free text must do the same.

`scripts/ops/caddy_validate.sh` validates `Caddyfile.staging` with the official `caddy` Docker image (free); the lead wires it into a CI job.

## Configuration
`LOG_HASH_SECRET` (16+ random characters, name only in `.env.example`) keys the daily hash. When `AC_ENVIRONMENT=production`, startup fails without it or with the `.env.example` placeholder. Elsewhere a random per-process key is used, so counters are not shared between instances and reset on restart. `RATE_LIMIT_WINDOW_SECONDS` is capped at 3600: the keys rotate at 00:00 UTC, so every counter restarts then, which is harmless for 60 s windows but would become a daily reset for windows of hours.

## Not verified
- `Caddyfile.staging` was not run through `caddy validate` (no Caddy binary reachable from the cloud session); the filter syntax follows the Caddy `filter` encoder docs. Run `caddy validate --config Caddyfile.staging --adapter caddyfile` before the next staging deploy.
- The access-log patch is tested against the real `express` and `morgan` modules with the framework's JSON line shape (200, 401, 404, 500), not against a running Medusa server (no database in this session).
- Query strings in the access-log `path` are not redacted; app routes put no personal data in URLs, but a client can.
- Docker's own container logs and any proxy in front of Caddy are outside this repo.

## Retention (AG-011-08, D-046)
Access logs keep their (masked) IP and user agent fields for **14 days**, then are deleted. See the HTTP access log row in [data-retention.md](data-retention.md). Caddy enforces it itself (`roll_keep_for 336h`); the backend containers need the ops cron described there.
