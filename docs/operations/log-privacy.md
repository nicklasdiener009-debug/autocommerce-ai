# Log privacy

Status: active (code) / staging config unvalidated
Owner: CEO (AG-015-05)

Rule: no raw visitor IP address, e-mail address or user agent is stored in a log, a counter or an error report ([security baseline](../security/security-baseline.md)). This closes gap G4 of the observability proposal (`observability.md` on the AG-015-03a branch; once that is merged, mark G4 as fixed by this document).

## Where addresses appeared and what changed
| Sink | Before | Now |
|---|---|---|
| Medusa HTTP access log (production JSON line) | `client_ip` = full address, `user_agent` = full string | middleware [request-log.ts](../../apps/backend/src/lib/privacy/request-log.ts), wired first in [middlewares.ts](../../apps/backend/src/api/middlewares.ts): `client_ip` is the /24 (IPv4) or /48 (IPv6) prefix, `user_agent` is `redacted` |
| Rate-limit counters in Redis (60 s window) | unkeyed SHA-256 of the address, guessable by hashing all IPv4 addresses | HMAC-SHA-256 under a key derived from a server secret and the UTC day ([privacy/index.ts](../../apps/backend/src/lib/privacy/index.ts) `dailyKeyedHash`); useless after 00:00 UTC |
| Caddy staging access log | remote IP, port, `X-Forwarded-For`, `User-Agent`, `Referer` in clear | `Caddyfile.staging` filter: IPs masked to /24 and /48, port and those headers deleted |
| Application log lines | already safe: `formatLog` replaces any non-identifier value | unchanged; `redactPersonalText` added for free text (e-mail, IP, user agent) |
| Business events and measurement | `ip` and `user_agent` keys are refused ([events.ts](../../apps/backend/src/lib/ops/events.ts)); measurement events carry neither | unchanged |

Rate limiting still counts the real client address (`clientIpKey` reads the socket and `X-Forwarded-For`, never `req.ip`), so limits behave as before.

## Configuration
The hash key comes from the first set of `LOG_HASH_SECRET`, `RATE_LIMIT_HASH_SECRET`, `JWT_SECRET`, `COOKIE_SECRET`. With none set, a random per-process key is used: counters are then not shared between backend instances. Set one of them in production.

## Not verified
- `Caddyfile.staging` was not run through `caddy validate` (no Caddy binary reachable from the cloud session); the filter syntax follows the Caddy `filter` encoder docs. Run `caddy validate --config Caddyfile.staging --adapter caddyfile` before the next staging deploy.
- The access-log change was unit-tested on the middleware, not observed in a running Medusa server's output.
- Query strings in the access-log `path` are not redacted; app routes put no personal data in URLs, but a client can.
- Docker's own container logs and any proxy in front of Caddy are outside this repo.
