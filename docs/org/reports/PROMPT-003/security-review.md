# PROMPT-003 security review (AG-003-05)

Status: record
Owner: CEO

Prompt: PROMPT-003 · Row S-01 · Brief: `docs/org/reports/PROMPT-003/AG-003-05-brief.md` (branch `claude/project-thread-map17n`, ff619a3) · Permission: R1, read-only (no pushes, no PRs, no code changes) · Date: 2026-11-27

## Scope and revisions reviewed
| PR | State at review | Commit reviewed |
|---|---|---|
| #28 Redis rate limits | merged | `ba2de6f` (main) |
| #29 private staging, Caddy, backups | merged | `b4f6a9a` (main) |
| #30 order emails | merged | `cc8ec51` (main) |
| #31 catalogue import | **open** | head `0cd7dd7`, re-checked at `d02944b` |
| #32 cart binding, reuse re-check | **open** | head `c2389e4`, re-checked at `b8e1f52` |

Baseline: `docs/security/security-baseline.md` and `docs/org/reports/PROMPT-002/security-review.md`. PROMPT-002 findings are not repeated; regressions were checked. If #31 or #32 change after the heads above, the delta needs a re-check.

## Re-check 2026-11-27 09:20 UTC
- #31 `0cd7dd7` → `d02944b`: only a merge of main (PR #30). The PR's own diff against main is identical apart from hunk context in `.env.example` and `medusa-config.ts` (catalogue module now registered after the notifications modules). No new findings.
- #32 `c2389e4` → `b8e1f52`: merge of main plus one integration test (a second paid event for the same mismatched session still emits `ac.payment.unreconciled` once and creates no order). Test code only. No new findings.

## Verdict
**No critical or high findings.** Nothing blocks merging #31 or #32 on security grounds. Fix S3-01, S3-02 and S3-04 before the first real staging deploy (P3-04 backups, AG-003-03 Mailpit check). S3-03 is a blocker for any public mode (P3-02), not for the private tunnel model.

| Severity | Count |
|---|---|
| Critical | 0 |
| High | 0 |
| Medium | 4 |
| Low | 5 |
| Info | 5 |

## Findings
| ID | Sev | File:line | Issue | Exploit or failure scenario | Recommended fix |
|---|---|---|---|---|---|
| S3-01 | Medium | `docs/operations/staging/backup.sh:20-21` | `pg_dump \| restic backup --stdin` under `set -eu` without `pipefail`: the pipeline's status is restic's only. | Postgres down, wrong user, or disk full: `pg_dump` fails, restic stores an empty/truncated snapshot and exits 0, the script prints `backup ok`. `forget --keep-daily 14 --keep-weekly 8` then rotates the good snapshots out, so after 14 days of silent failure the dailies are all empty (weeklies after 8 weeks). No alert on failure either. | Dump to a pipe with an explicit status check (e.g. `pg_dump ... > fifo & ...; wait $!`), or run under `bash -o pipefail`; reject a dump smaller than a floor; add `OnFailure=` to the systemd unit or a heartbeat; run `forget` only after a verified backup. |
| S3-02 | Medium | `docs/operations/staging/backup.sh:23`, `backup.env.example` | The VM holds one bucket key that can also delete (`forget --prune` needs delete). | Anyone who gets the VM (or the `deploy`/docker group, root-equivalent) can wipe or encrypt every backup with the same key; backups do not survive the incident they exist for. | VM key write-only (no delete) plus provider object lock / versioning where available (GUESS: R2 bucket lock rules, B2 object lock, OCI retention rules); run `forget --prune` from the owner's Mac with a separate key, or use restic rest-server `--append-only`. Owner decision P3-04 should name the key scope. |
| S3-03 | Medium (public mode); Low (private) | `apps/backend/src/api/store/ac/rate-limits.ts:298`, `start/route.ts:309`, `status/route.ts:240` | The storefront server calls the backend directly (`http://backend:9000`) and forwards no client IP, so `start_ip` and `status_fail_ip` count the storefront container's address for every customer (the design note says so in 4.2). | One client drives 300 checkout starts/min through the storefront (random cart ids matching the pattern also count) and every customer gets 429 on checkout for the rest of the window, repeatable forever. Failing mode is a limit hit, not an outage, so fail-open does not help. Same for 30 failed status lookups (valid tokens unaffected, so lower impact). | Before any public mode: have the storefront pass the real client IP in a header the backend trusts only from the storefront (shared secret or the storefront's peer address), and key `start_ip`/`status_fail_ip` on it; or move the per-IP ceiling to Caddy/storefront and drop `start_ip` in the backend. |
| S3-04 | Medium | `docker-compose.staging.yml:152` | The worker joins `data` and `egress` only; Mailpit is on `app` only. In Medusa `workerMode: worker` runs subscribers and scheduled jobs (`medusa-config.ts:56`), so all email sending happens in the worker. | `SMTP_HOST=mailpit` does not resolve from the worker: every order confirmation and every `ops-payment-unreconciled` operator alert fails and retries forever. The alert is the safety net for "paid but no order" (AG6-01/AG6-03), so the control is silently off in staging. | Add the worker to the `app` network (or a dedicated `mail` network shared by worker and mailpit). Include "operator alert arrives in Mailpit" in the staging smoke run. |
| S3-05 | Low | `apps/backend/src/api/store/ac/checkout/[cart_id]/start/route.ts` (#32, after `validateCart`, `bindingHash(await loadBindingCart(...))`) | The binding hash is computed from a second cart read, after `validateCart`. The start route's lock is `ac-checkout:<cart_id>`; store cart edits run Medusa's own workflows, which do not take that key. | A concurrent cart edit that lands between validation and the binding read is bound as if validated (e.g. a same-price variant swap that `validateCart` would refuse). Narrow race; webhook and completion checks then pass because they compare against that hash. Reasoned from code, not reproduced. | Hash the exact snapshot that `validateCart` checked (load once with `BINDING_CART_FIELDS` plus the validation fields), or re-validate the binding cart; alternatively take the same lock key Medusa's cart workflows use. |
| S3-06 | Low | `apps/backend/src/modules/notifications/container.ts:331-345, 383-400` | Detection reads at most 500 sessions from the last 48 h with no ordering, and does at most 50 Stripe lookups per run, re-checking the same pending sessions every run. | An abuser creates many pending sessions (10 per cart, 300/min per IP); a real "captured without order" whose Medusa session is still pending is never looked up, so no operator alert from the job (the status route still flags it if the customer polls). | Order by `created_at` DESC, skip sessions whose stored `expires_at` passed more than the threshold ago or that Stripe already showed as expired, and remember "checked, not captured" results. |
| S3-07 | Low | `apps/backend/src/modules/notifications/providers/email/options.ts:184-192` | Any SMTP host is accepted with `SMTP_SECURE=false` and `SMTP_REQUIRE_TLS=false` (the defaults). | When a real relay replaces Mailpit (P3-05) and the flag is forgotten, a STARTTLS-stripping network position gets the SMTP password and customer emails/order contents in clear. | Refuse `smtp` to a host other than `mailpit`/`localhost`/`127.0.0.1` unless `secure` or `requireTLS` is true; set `tls.minVersion: "TLSv1.2"`. |
| S3-08 | Low | `docs/operations/staging-runbook.md:140` | Admin user created with `medusa user -e <email> -p <password>` on the command line. | The password lands in the Mac's shell history and is visible in `ps`/`docker` process args on the VM while it runs. | Use `medusa user -e <email> --invite` and accept the invite through the tunnel, or read the password with `read -rs` into an env var as step 6 does for the Stripe key. |
| S3-09 | Low | `docker-compose.staging.yml:97, 152` (`egress: {}`) | Backend and worker have unrestricted outbound internet; the comment says "for outbound HTTPS (api.stripe.com)". | No SSRF sink exists today (import stores image URLs, never fetches: checked). Any future fetch (image download, supplier feed URL) would reach the whole internet and the OCI instance metadata service (169.254.169.254). | Note in the catalogue import design that any future fetch needs an egress allow-list (forward proxy) and a metadata-address block; keep "URLs are stored only". |
| S3-10 | Info | `src/api/admin/ac/catalogue-import/shared.ts:25-30` (#31) | Import rate limit is per client IP. Through the tunnel every request has the same IP (Caddy sees the Docker gateway). Whether the middleware runs before or after Medusa's admin authentication was not verified. | If before auth, unauthenticated requests through the tunnel can use up the admin's 30/min (only tunnel users can reach it today). | Key on the authenticated actor (`req.auth_context.actor_id`) when present; confirm ordering with a test that 31 unauthenticated calls do not 429 an authenticated one. |
| S3-11 | Info | `src/modules/catalogue-import/lib/run.ts:41, 108-111` (#31) | Apply lock TTL is 900 s; a long apply (1000 products, 5000 variants, product by product) may outlive it. | A second apply of the same source can then start; handle/SKU uniqueness in Medusa limits the damage to failed records and a `partial` report. | Extend the lock while applying, or size the TTL from the plan. |
| S3-12 | Info | `docker-compose.staging.yml:234`, `stripe-cli.env.example` | The forwarder holds a full `sk_test_` key. | A leak of the forwarder env gives full TEST-account API access (no money, but data and webhook config). | Prefer an `rk_test_` restricted key with only what `stripe listen` needs (the guard already allows it). |
| S3-13 | Info | `Caddyfile.staging:43-54` | Admin API and Mailpit UI rely on the SSH tunnel; Mailpit has no auth and holds customer emails. | Fine in the private model. A public mode that reuses this file would expose Mailpit and the unthrottled admin login. | The public-mode Caddyfile must drop `:8025`, add TLS and an admin access control (already stated in the header; keep it as a P3-02 checklist item). |
| S3-14 | Info | #32 `cart-binding.ts` `compareBinding` (`unbound` fails closed) | Sessions started before the #32 migration have no binding. | A customer who pays an older open session after deploy gets no order (needs_attention). Correct fail-closed behaviour, but a deploy-time surprise. | Deploy #32 when no Checkout Session is open, or expire open sessions first. |

## Checked and found correct
- **Client IP (#28):** `req.ip` is not used; `TRUSTED_PROXY_HOPS` is integer 0 to 5, default 0 (TCP peer), right-most-N selection, falls back to the peer when the header is short, IPv4-mapped and port forms normalised. Staging sets 1; the backend is reachable only from Caddy and internal containers, and Caddy (2.5+ default, no `trusted_proxies`) replaces a client-sent `X-Forwarded-For`, so tunnel clients cannot spoof it (Caddy behaviour taken from its documentation, not executed).
- **Limiter (#28):** atomic Lua `INCR`+`PEXPIRE`, TTL re-applied if lost, identifiers SHA-256 hashed in keys, prefix validated, fail modes as designed (status fail closed, start fail open), 500 ms command timeout and no offline queue, logs carry the limiter name only. B-01 design preserved: only failed lookups count; with a 256-bit token the post-limit correct-guess path is not a real risk (as accepted in PROMPT-002).
- **Order emails (#30):** sent only for orders captured through `stripe-checkout` (re-checked at send time), recipient validated against a strict pattern, payload has no name/address/phone, every HTML value escaped, subject CR/LF stripped, SMTP error text never passed on, nodemailer logger off, `formatLog` drops non-identifier values, memory transport refused outside `NODE_ENV=test`, noop default sends nothing, operator alert carries ids and amount only.
- **Staging compose (#29):** ports bound to `127.0.0.1` only; `data` and `app` networks internal; Postgres and Redis on `data` only, no published ports; Redis password from a Compose secret into a 600 file, `requirepass`, health check without the password in args; Postgres password via `_FILE`; images digest-pinned; app containers `no-new-privileges`, `cap_drop: ALL`, `pids_limit`, non-root (uid 1000 / 65534); Caddy read-only with tmpfs, `admin off`, no ACME; storefront gets only its three public variables, not `staging.env`; Stripe forwarder refuses non-TEST keys. Env files and `secrets/` are git-ignored (`git check-ignore` verified for all five names).
- **TLS posture (#29):** plain HTTP behind the SSH tunnel is acceptable: SSH is key-only, root login and passwords off (runbook step 2), security list allows 22 from the owner's IP only; internal Postgres without TLS stays on an internal Docker network.
- **Backups (#29), apart from S3-01/S3-02:** restic encrypts client-side, no plaintext dump on disk, restic container `cap-drop ALL`, restore drill uses a throwaway `--network none` container and never the live DB.
- **Catalogue import (#31):** routes under `/admin` (Medusa admin auth; integration test asserts 401 without auth and with a publishable key; no `/store` route); strict zod schemas with control-character checks and length limits; 5 MB file / 6 MB body / 1000 products / 5000 variants; CSV parser rejects malformed quotes; report CSV neutralises `= + - @ TAB CR`; run id validated before use in `Content-Disposition`; image URLs: https only, no credentials, query, fragment or port, exact host allow-list, extension allow-list, stored never fetched; ownership by `<source>:` external id, protected fields listed; no raw SQL (Query graph and workflows only); preview is never trusted on apply (re-planned from fresh state); errors returned as codes, never stack/SQL/input.
- **Cart binding (#32):** hash covers items, prices, email, both addresses, shipping and totals; checked at webhook pre-check and again in `completeCartWorkflow.hooks.validate`; binding written before the checkout URL leaves the backend; unbound or other-session records fail closed; `markAttention` is a single conditional UPDATE so the event is emitted once; reuse requires Stripe to show the session open, TEST mode, EUR, matching metadata, amount and expiry margin; the webhook keeps the PROMPT-002 checks (signature on raw body, de-duplication, amount, orphan) ahead of the new one; status route exposes `needs_attention` only after the token check.

## Not checked
- No tests, builds or containers were run; nothing was deployed. Findings are from reading code and config at the commits above.
- Medusa internals: ordering of Medusa's admin authentication vs custom route middlewares (S3-10); the lock key used by Medusa's cart workflows and whether `hooks.validate` runs inside the completion lock (S3-05); Medusa session cookie flags over `http://localhost`.
- Caddy's `X-Forwarded-For` handling and access-log header redaction were taken from Caddy's documented defaults, not observed.
- Whether `/bin/sh` on Ubuntu 24.04 (dash) would support `pipefail` (S3-01 holds either way, since the script does not set it).
- Dockerfiles beyond `USER node`; image contents and CVEs; Stripe CLI and Mailpit internals; OCI security list and IMDS configuration on a real VM.
- Storefront changes in #32 (`e2e/checkout.stripe.spec.ts` only, test code).
- Legal or GDPR compliance is not claimed.

Token figures: n/a (not reported).

## Fix re-check: PR #33 (`ea2945e`), 2026-11-27 09:30 UTC
| ID | Result | Note |
|---|---|---|
| S3-01 | fixed | Dump file with own exit status, size and table floors, OnFailure marker. Nit: `restore-drill.sh` still pipes `restic dump` into `cat`, so a failed download is caught only by the following pg_restore/product checks (drill still fails correctly). |
| S3-02 | fixed with residual | No init/forget/prune on the VM; admin key on the Mac; 30-day bucket lock (free-plan support GUESS until P3-04). Advisory: use `prune --max-unused unlimited` so prune never repacks locked packs younger than 30 days. |
| S3-04 | fixed | Worker and backend on internal `mail` network with Mailpit. Residual Info: Mailpit also on `app` for the UI, so the storefront can reach its SMTP and API. |
| S3-08 | fixed | Invite flow, no password argument. |
| S3-09 | accepted risk | Documented with the condition for any future server-side fetch. |

## Fix re-check: PR #34 (`31f7d82`), 2026-11-27 09:35 UTC
| ID | Result | Note |
|---|---|---|
| S3-05 | fixed | Hash of the validated snapshot; re-read after reuse and after `setBinding`, 400 on difference. Nit: the first `assertUnchanged(cart)` compares the object with itself (no-op). |
| S3-03 | code fixed, not yet effective | Not spoofable through Caddy on :9000 or :8000 (Caddy replaces client XFF; documented default, not observed). Staging `storefront.env.example` and runbook do not set `TRUSTED_PROXY_HOPS=1` for the storefront, so it forwards nothing. Verify in the staging smoke that Next.js does not append its peer to `x-forwarded-for`. Public mode: key IPv6 on /64. |

## Fix re-check: PR #35 (`769f6b9`) and final #34 verdict, 2026-11-27 14:05 UTC
- #34 `31f7d82` VERIFIED (S3-03 code, S3-05).
- #35 `769f6b9` VERIFIED: storefront `TRUSTED_PROXY_HOPS=1` in env template, runbook and compose comment (S3-03 now effective in staging); prune `--max-unused unlimited`; restore drill checks `restic dump` exit status and empty dumps.
- Open staging smoke item: confirm Next.js does not append its socket peer to `x-forwarded-for` (else per-IP limits share Caddy's IP: not spoofable, ineffective).

## Fix re-check: PR #37 (`4e9f0c4`), 2026-11-27 14:35 UTC
| ID | Result | Note |
|---|---|---|
| S3-07 | fixed | Startup refuses non-catcher SMTP without `secure`/`requireTLS`; TLS 1.2 minimum. Assumed Medusa calls `validateOptions` at registration (not verified in Medusa source). |
| S3-06 | fixed with residual (Low) | Oldest-first paging, `ac_payment_check` with final outcomes and backoff, never-checked first. Residual: never-checked FIFO drains at 600/h, so a flood above ~10 sessions/min delays a later real session; past 5000 sessions/48 h the newest are truncated (warning only). Later fix: list completed Checkout Sessions from Stripe (`status=complete`, `created>=since`) and compare with orders. |
