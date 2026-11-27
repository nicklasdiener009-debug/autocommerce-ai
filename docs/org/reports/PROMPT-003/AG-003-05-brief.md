# Agent brief — AG-003-05 (independent security review, read-only)

Status: authoritative
Owner: CEO

Prompt: PROMPT-003 · Rows S-01 · Model: strongest available, high effort · Permission level: R1 (read-only; no pushes, no PRs, no code changes)

## Scope
All PROMPT-003 changes on `main`: PRs #28 (Redis rate limits), #29 (private staging compose, Caddy, backups), #30 (order emails), #31 (catalogue import, once merged), #32 (cart binding, session reuse, delayed webhooks, once merged). Baseline: `docs/security/security-baseline.md` and `docs/org/reports/PROMPT-002/security-review.md` (do not repeat; check for regressions).

## Focus
Admin access and API authorisation (`/admin/ac/catalogue-import`), import file validation and size limits, injection (CSV formula, JSON, SQL via filters), image URL allow-list, Redis and Postgres exposure in `docker-compose.staging.yml`, Caddy config, TLS posture of the SSH-tunnel model, secrets handling (env files, Compose secrets, backup.env), Stripe webhook processing and the new binding checks, guest order access, rate-limit bypass (X-Forwarded-For, TRUSTED_PROXY_HOPS, fail modes), email provider integration and personal data sent or logged, backup access (restic, R2 token scope), container permissions.

## Output
`docs/org/reports/PROMPT-003/security-review.md` content returned to the CEO thread as a message or file path in your own branch (CEO commits it): findings table (ID, severity critical/high/medium/low/info, file:line, issue, concrete exploit or failure scenario, recommended fix), "checked and found correct", "not checked". Do not claim legal or GDPR compliance. Token figures only if shown, else "n/a (not reported)".
