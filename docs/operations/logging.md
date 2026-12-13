# Logging: where, how long, caps

Status: describes the repo as built (2c line); staging values unvalidated on a running VM
Owner: operations (B150-04)

One page for operators. The privacy rules and the redaction design are in [log-privacy.md](log-privacy.md); retention periods per data class are in [data-retention.md](data-retention.md). This page only adds where logs live and what caps them.

## Where logs are
| Source | Where | Cap |
|---|---|---|
| Backend, worker, storefront, Postgres, Redis, Caddy, Stripe CLI, Mailpit (staging) | Docker `json-file` logs on the VM, read with `docker compose logs <service>` | **10 MB x 5 files per container** (`x-logging` in `docker-compose.staging.yml`, applied to all eight services) |
| Caddy request log | `/var/log/caddy` (tmpfs, RAM only) inside the Caddy container | rolls at 10 MiB, `roll_keep_for 336h` (14 days); emptied on restart |
| Local development compose (`docker-compose.yml`, Postgres and Redis) | Docker default (no cap set) | none: development only, not for a shared host |

The caps are size-based, not time-based: a quiet VM can keep old lines. The 14-day deletion rule and its cron jobs are described in the access-log row of [data-retention.md](data-retention.md); do not copy them here.

## What must never be in a log
No raw IP address, e-mail address, user agent, order-link token, newsletter token or secret. Access logs are masked (IP to /24 or /48, user agent `redacted`, referrer origin only); app log lines go through `formatLog` and free text through `redactPersonalText`; business events refuse `ip` and `user_agent` keys. Details and tests: [log-privacy.md](log-privacy.md). A new log call that prints free text must use `redactPersonalText`.

## Operating rules
- Never ship container logs to long-term storage or a third party without an owner decision and a data-processing check.
- Share a log excerpt only after reading it for personal data; prefer `grep` of counts and codes (`scripts/org/quiet.sh` keeps test logs out of chat).
- A new compose service must carry `logging: *logging`. `scripts/tests/test_compose_logging.py` fails otherwise.

## Not verified
- The caps were read from the compose file, not observed on a running host (`docker inspect` on the VM shows the effective `LogConfig`).
- The hardening branch B131-04 (`00b0b93e`) changes the same compose file; the logging anchor is unchanged there.
