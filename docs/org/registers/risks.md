# Known issues and risk register

Status: authoritative
Owner: CEO

| ID | Type | Description | Impact | Mitigation | Status |
|---|---|---|---|---|---|
| R-001 | Limitation | No GitHub repo/CI | – | Repo nicklasdiener009-debug/autocommerce-ai attached 2026-11-25 23:10 UTC; CI still to set up in PROMPT-001 | MITIGATED |
| R-002 | Limitation | Subagents share one container filesystem; path limits are instruction-enforced | An agent could edit outside its scope | Separate worktrees + CEO diff check per task | ACCEPTED |
| R-003 | Limitation | Dollar cost per subagent not reported; CLI JSON reports cost | Cost tracking partial | Record what tools report, n/a otherwise | ACCEPTED |
| R-004 | Dependency | UPDATE STATUS button needs the viewer's Claude Code Remote connector with fire_trigger | Button may fall back to queued request | Fallback queue + "update status" message | OPEN – verify on owner's device |
| R-005 | Limitation | Container is ephemeral | Local worktrees lost | Commit and push deliverables (or copy to /mnt/project-files for non-repo files) before closing agents | ACCEPTED |

## PROMPT-001 risks (likelihood/impact: L/M/H)
| ID | Description | Likelihood | Impact | Mitigation | Owner | Status |
|---|---|---|---|---|---|---|
| R-006 | main is not technically protected (D-011); a mistaken push or merge with red CI is possible | M | M | Agents push only to claude/* and task/*; CLAUDE.md forbids main; owner or CEO (D-019) merges only with green CI; CODEOWNERS | CEO | ACCEPTED (owner, D-011) |
| R-007 | No GitHub secret scanning / push protection on a private Free repo | L | H | gitleaks CI job over full history, .gitignore for env/key files, .claude/settings.json deny rules, reviewer check | CEO | MITIGATED |
| R-008 | GitHub settings cannot be read or changed from the Claude session (proxy blocks settings API) | H | L | Owner applies settings from documented tables; CEO verifies behaviour | Owner | ACCEPTED |
| R-009 | Stack decision pending delays CI, dev env and required checks | M | M | Stack-neutral work proceeds; evaluation in its own thread | Owner | CLOSED (D-010 approved 00:35 UTC; skeleton and Stack CI merged) |
| R-010 | Claude Code CLI agents are blocked by permission prompts in headless mode (compound shell commands) | H | L | Briefs require single commands; CEO runs git for agents | CEO | MITIGATED |
| R-011 | Free GitHub Actions minutes for private repos may run out as CI grows | L | M | Keep CI small, path filters, concurrency cancel, timeouts. Measured: Stack CI about 2 min per run (run 45732706784), CI about 15 s; free quota 2,000 min/month | CEO | OPEN |
| R-012 | Medusa >=2.19 ships proprietary Enterprise packages gated by a licence key; a future upgrade or setting could pull in paid terms | L | M | D-017: never set MEDUSA_LICENSE_KEY or enable EE features; review release notes on each Medusa upgrade | CEO | OPEN |
| R-013 | Medusa allows one registered customer per email across stores (spike V-11), so per-store accounts need custom work | M | M | D-016: guest checkout first; design store-scoped accounts in a later product prompt | CTO | OPEN |
| R-014 | Arm runtime (free Oracle VM is Arm) not tested; spike V-4 partly blocked | M | M | Test the stack on Arm before the first deployment prompt | CEO | REDUCED (Linux arm64 containers on Apple M5 pass; Oracle Ampere run pending; PROMPT-003 run C ready but BLOCKED, owner chose "Not now" for the VM on 2026-11-27) |
## PROMPT-002 risks
| ID | Description | Likelihood | Impact | Mitigation | Owner | Status |
|---|---|---|---|---|---|---|
| R-015 | Cloud sessions cannot reach api.stripe.com (D-020), so payment code is debugged only in CI | H | M | Signed-fixture integration tests locally; real Stripe test mode in the E2E workflow | CEO | ACCEPTED (owner, D-020) |
| R-016 | Custom Stripe Checkout payment provider (no official one) could mis-map payment states | M | H | Contract section 6 mapping, amount/currency check, idempotency tests, independent security review | CTO | MITIGATED (26 integration tests, 3 green real-Stripe E2E runs, security review; stays watched) |
| R-017 | Guest order data exposed via Medusa's unauthenticated `GET /store/orders/:id` | M | H | Block route for guests; token-guarded status route | CTO | MITIGATED (route blocked for guests, integration test; token-guarded status route) |
| R-018 | Test VAT/shipping configuration mistaken for compliant setup | L | H | D-021 labels, storefront demo banner, market-and-checkout-rules.md | Owner | OPEN |
| R-019 | Claude-written NL/DE translations contain errors | M | M | Mark for native review before real sales | Owner | OPEN |
| R-020 | Stripe-hosted Checkout page automation in CI may be flaky (bot checks, UI changes) | M | M | Stable selectors, retries limited to 1, fallback evidence from webhook logs | QA | OCCURRED, MITIGATED (Stripe moved the card form into an iframe and pre-ticks Link; helpers adapted, diagnostics log every frame) |
| R-021 | Actions secrets cannot be listed from the cloud session; key presence is owner-reported until a run proves it | M | L | E2E job prints "secret present" (never the value) | CEO | CLOSED (CI log 2026-11-26 shows "STRIPE_TEST_SECRET_KEY present: yes") |
| R-022 | Medusa 2.23.0 enables TLS for Postgres unless the URL has localhost/127.0.0.1 or `sslmode=disable`; container-to-container URLs fail without it | M | M | `sslmode=disable` on the internal Docker network in the staging design; arm-compatibility.md section 5 | DevOps | MITIGATED |
| R-023 | 1 moderate advisory (`ajv` ReDoS via Medusa migration CLI tooling, Dependabot alert on main) | L | L | Not reachable from request input; track through Dependabot or a Medusa update | CTO | MITIGATED (override to ajv 8.20.0 in #47; Dependabot alert 1 fixed 2026-12-01; PROMPT-004 report) |
| R-024 | Rate limits are per process and the status limit shares one bucket for all storefront visitors | L | L | PROMPT-003: shared Redis limiter (#28) and the real client IP forwarded by the storefront (#34, `TRUSTED_PROXY_HOPS=1` behind Caddy). Staging smoke step 6a still has to show that Next does not append Caddy's IP | CTO | MITIGATED |
| R-025 | One unexplained E2E failure: "@stripe nl: cancel on Stripe keeps the cart and is never paid" (testid `checkout-cancelled` not found) on PR #31 head 0cd7dd7, which changed no storefront code; passed on d02944b and dcfb40e. Trace not readable from the sandbox | L | M | Not called a flake; rerun history is watched. If it recurs, download the Playwright trace and fix the cause | QA | MITIGATED (not recurred in any E2E run since PROMPT-003, including every PROMPT-004 merge; reopen if it recurs) |
| R-026 | Guest email addresses persist in Medusa's notification table (`to` field) with no retention limit | M | M | Owner decision on a retention period and deletion job; no GDPR claim is made | CEO | OPEN – awaiting owner |
| R-027 | Backups go to Backblaze B2 free 10 GB (owner P3-04, 2026-11-27); whether B2 needs a card and whether Object Lock retention is free are GUESS until checked | L | M | Check both before the first upload; until then the restore drill is isolated in the cloud only | DevOps | OPEN |
| R-028 | Per-IP limits key IPv6 per full address, which a client can rotate inside its /64 | L | L | Fixed in PR #42 (`85847cd`): per-IP limits key IPv6 on its /64 prefix; IPv4 and IPv4-mapped addresses unchanged; unit tests | CTO | MITIGATED |
| R-029 | A catalogue apply longer than the lock lease (300 s, renewed per product) could overlap a second apply if a single product stalls past the lease | L | L | GUESS: far above current feed sizes; large feeds via the CLI; reported as `lock_lost` | CTO | ACCEPTED |
| R-030 | Storefront renders only `/demo/*.svg` images, so allow-listed remote catalogue images are stored but not shown | L | L | Built in PROMPT-006: `CATALOGUE_IMAGE_HOSTS` at build time, https only, no redirects. Not yet checked in a browser or merged | CTO | OPEN |
| R-031 | Unreconciled-payment detection (backstop) can be delayed by a flood of unpaid checkout sessions: never-checked sessions drain at 50 lookups per 5 min, and past 5,000 sessions in 48 h the newest are cut off (`detection.truncated`) | L | M | The webhook and the status-route flag stay the primary paths. Later: list paid sessions from Stripe (`checkout.sessions.list`, status complete, created since) and compare them with orders, so the cost follows real payments (security review S3-06 residual) | CTO | OPEN |
| R-032 | Test coverage is below the testing strategy's 95% target for money and order code. The HTTP integration run measured stripe-checkout 74.5/57.3, order-access 81.0/70.4 and notifications 79.3/57.3 (lines/branches %); the gaps are mostly error and fallback branches | M | M | PR #42 (`85847cd`) added error and fallback unit tests: unit coverage is now stripe-checkout 98.8/97.9, order-access 100/88.9, start and status routes 100/97, lib/checkout 100/91.2 (lines/branches %). Integration-run branch coverage is still lower; thresholds not yet enforced | QA | MITIGATED (thresholds enforced for money/order code in #47; new supplier code tracked as R-034) |
| R-033 | Dependabot alert #3 (critical): `cross-spawn` 7.0.6, GHSA-ghv9-86vm-4v8m, command injection on Windows only; patched in 7.1.0. Pulled in only by dev and build tooling (`eslint` 9.39.5 in both apps, `jest` 29.7.0 via `jest-changed-files` > `execa` 5.1.1); `pnpm why --prod` finds no production path | L | L | Not exploitable on Linux (CI, servers) and not in the runtime dependency tree. The patched 7.1.x releases date from 2026-11-28/29, younger than the ~two-week supply-chain wait, so no override yet: add `cross-spawn@>=7.0.0 <7.1.0` override on or after 2026-12-12 | CTO | OPEN |
| R-034 | The supplier folders (`src/lib/supplier/**`, `src/modules/supplier*/`) have no enforced coverage threshold (AG8-17) | L | M | QA measures their coverage and sets thresholds at the measured floor, never lower than measured | QA | OPEN |
## PROMPT-009..015 risks
| ID | Description | Likelihood | Impact | Mitigation | Owner | Status |
|---|---|---|---|---|---|---|
| R-040 | No real supplier has a documented ordering API in the project, so supplier ordering is proven only against the simulation connector | H | M | Contract-tested connector framework; live connector only after an owner decision with a real supplier's documentation; reports print SIMULATED | Owner | OPEN |
| R-041 | Refund execution is forbidden by design in `stripe-checkout`; PROMPT-009 refund automation needs an owner decision even in TEST mode | H | M | Refund requests, approvals and reconciliation built first; execution path behind governance level 0 until the owner decides | Owner | OPEN |
| R-042 | Medusa's Redis event bus delivers at least once and can reorder; a consumer that trusts order or uniqueness could repeat an irreversible action | M | H | Event envelope with `event_id`, `processed_event` per consumer, irreversible actions keyed by their own idempotency key (commerce-operations.md 2.4), replay tests | CEO | OPEN |
| R-043 | Customer identity in support is limited to the guest order access token; customers who lost the link cannot be served automatically | M | L | Escalation to a person; no order data without verification | CEO | ACCEPTED |
| R-044 | Six parallel wave 1 packages plus PROMPT-007/008 integration compete for the lead's review and CI capacity | M | M | File-disjoint packages, one wave PR, shared files only by the lead, concurrency raised only when integration keeps up | CEO | OPEN |

## Change log
- 2026-11-26 Migrated into repository docs/org (PROMPT-001, T-001-01); paths updated; no rule changed.
- 2026-11-26 PROMPT-001 CEO: added PROMPT-001 risks with likelihood, impact and owner columns.
- 2026-11-26 PROMPT-001 CEO (review fixes): R-005 mitigation updated for the repo (F-04).
- 2026-11-26 01:08 UTC PROMPT-001 CEO: R-009 closed, R-011 measured, R-012..R-014 added from T-001-07/08.
- 2026-11-26 CEO: R-006 mitigation updated for D-019.
- 2026-11-26 PROMPT-002 CEO: R-015..R-021 added.
- 2026-11-26 PROMPT-002 CEO (close): R-014 reduced, R-016/R-017/R-020 mitigated, R-021 closed, R-022..R-024 added.
- 2026-11-27 PROMPT-003 CEO: R-024 mitigated; R-025..R-032 added; R-014 blocked on owner (no VM yet), R-027 now B2.
- 2026-11-27 CEO (PROMPT-004 prerequisites): R-028 and R-032 mitigated by #42; module seams AG7-13..15 fixed by #41.
- 2026-12-01 AG-004-02: R-033 added (`cross-spawn` Windows-only advisory, bump on or after 2026-12-12); `glob` advisory GHSA-qxr8-q827-836c fixed by override to 14.0.6.
- 2026-12-11 PROMPT-009..015 lead: R-040..R-044; R-040..R-079 reserved for this programme.
