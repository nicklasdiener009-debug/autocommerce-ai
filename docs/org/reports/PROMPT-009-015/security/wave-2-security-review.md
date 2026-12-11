# PROMPT-009..015 wave 2 security review (AG-015-03b phase 2)

Status: draft, awaiting lead review
Owner: CEO (lead thread "Run the PROMPT-009 to 015 programme"); author AG-015-03b phase 2

Adversarial delta review of the wave 2 packages, read as diffs against their bases, before integration. Phase 1 (wave 1, SEC-0915-01 to -17) is `docs/security/reviews/PROMPT-009-015-security-review.md` on branch `task/AG-015-03b-security-review` (`30e4552`); this file uses the same format and continues its numbering.

No product code was changed. Every test ran against a local Medusa test server, local Postgres 16 and local Redis only. No external scanning, network targets, live providers or spending.

## Scope

| Package | Branch head | Base | Reviewed |
|---|---|---|---|
| AG-010-02 support intake and privacy requests | `08dfe1f` | `c39b4e8` | yes |
| AG-011-02 runtime commerce CEO | `775a645` | `c39b4e8` | yes |
| AG-012-02 price proposals | `75f300e` | `c39b4e8` | yes |
| AG-015-03a backup, incident, observability | `1958542` | `c39b4e8` | yes |
| AG-013-02 marketing ops | `3342b6b` | `d60a524` | yes |
| AG-009-04 order orchestration | `8008d8b` | `d60a524` | yes |
| Lead fixes PR 101 (SEC-0915-02, HTTP `testMatch`) | `2ff9281` | `4076b02` | yes |
| AG-009-03 risk, returns, refunds | not landed | | pending |
| AG-014-01 store registry | not landed | | pending |

## Summary

| Severity | Count | IDs |
|---|---|---|
| Critical | 0 | |
| High | 1 | SEC-0915-18 |
| Medium | 4 | SEC-0915-19, -20, -21, -22 |
| Low | 12 | SEC-0915-23 to -34 |
| Info | 10 | SEC-0915-35 to -44 |

The wave 2 code keeps the wave 1 controls: every new decision route checks for a signed-in admin user, SQL is parameterised, money is safe-integer, new history tables are append-only, and nothing reaches a live provider (mock ad adapters and mailer, no ack transport, live `price.apply` denied outside production). The one High is a privacy-request identity check that proves ownership of *an* order but not of the e-mail address the request acts on, so a stranger can have another person's support contacts erased, exported or re-pointed. The Mediums are pricing guard rails that trust the caller's own cost model, a governance `allow` that survives a failed write, an admin/API-key path that mints "confirmed" double opt-in consent, and a marketing sweep that stops watching older campaigns.

PR 101 fixes SEC-0915-02 as intended (see "Lead fixes PR 101").

Evidence classes: **PoC** = a committed test reproduces it (open findings use `it.failing`). **Code** = verified by reading the cited lines, no PoC. **Agent-reported** = found by a read-only reviewer subagent and re-read by the author at the cited lines.

## Findings

Paths are under `apps/backend/src/` on the package branch.

| ID | Sev | Title | Where | Evidence | Owner package |
|---|---|---|---|---|---|
| SEC-0915-18 | High | Privacy request is "verified" by any order token, not by the order of the address it acts on; another person's contacts can be erased, exported or re-pointed | `lib/support-intake/intake.ts:121-147`, `modules/privacy-request/service.ts:435-458,595-631,780-793`, `api/admin/ac/privacy-requests/[id]/verify/route.ts` | PoC | AG-010-02 |
| SEC-0915-19 | Medium | Margin floor, step limit, cooldown and min/max price are checked against the caller's own cost model, rule set and fee schedule | `workflows/pricing/propose.ts:30-104`, `modules/pricing/rules.ts:259-321` | PoC (demonstration) | AG-012-02 |
| SEC-0915-20 | Medium | A stored governance `allow` is replayed after a failed price write, skipping later pauses, autonomy changes and approval expiry | `workflows/pricing/apply.ts:63-76,139-156`; `modules/governance/service.ts:483-505` | Code | AG-012-02 (and AG-011-01 governance) |
| SEC-0915-21 | Medium | Any admin or secret API key can create a "confirmed" double opt-in consent for any address | `workflows/marketing-ops/flows.ts` (`signupFlow`, `confirmFlow`), `api/admin/ac/marketing/consent/{signups,confirm}/route.ts` | PoC | AG-013-02 |
| SEC-0915-22 | Medium | Marketing sync sweep reads only the 100 newest campaigns; older active campaigns lose drift, overrun and settlement checks | `workflows/marketing-ops/flows.ts:1594-1613`, `modules/marketing-ops/service.ts:750-762` | Code | AG-013-02 |
| SEC-0915-23 | Low | Secret API keys can verify privacy requests and read requester addresses | `api/admin/ac/privacy-requests/[id]/verify/route.ts`, `privacy-requests/route.ts`, `[id]/route.ts` | PoC | AG-010-02 |
| SEC-0915-24 | Low | Anyone can lock an address out of the contact form (and the privacy channel) via the per-address limit | `api/store/ac/support/contact/route.ts:104-108`, `lib/support-intake/limits.ts:21-26` | Agent-reported, Code | AG-010-02 |
| SEC-0915-25 | Low | A fulfilment notice can be sent twice when an attempt outlives its 120 s lease | `workflows/order-ops/notices.ts:52-55,107-169,239-248`, `workflows/order-ops/deps.ts:128` | Agent-reported, Code | AG-009-04 |
| SEC-0915-26 | Low | Creative claims checker is fooled by invisible characters and misses common health and price claims | `lib/marketing-ops/claims.ts:58-82,124-141` | PoC | AG-013-02 |
| SEC-0915-27 | Low | Consent subject keys are unkeyed SHA-256 of store id and address, so they can be reversed by guessing | `lib/marketing-ops/consent.ts:55-62` | PoC | AG-013-02 |
| SEC-0915-28 | Low | Notice re-send records no admin identity; governance sees only the system actor | `modules/order-ops/service.ts:872-889`, `workflows/order-ops/notices.ts:123` | Agent-reported, Code | AG-009-04 |
| SEC-0915-29 | Low | Price apply records a caller-supplied `approval_id` that governance never checked | `workflows/pricing/apply.ts:99-102` | Code | AG-012-02 |
| SEC-0915-30 | Low | A proposal stuck in `applying` can only be finished by the admin who started it | `modules/governance/service.ts:455-465`, `modules/pricing/service.ts:452-466` | Agent-reported | AG-012-02 |
| SEC-0915-31 | Low | Cost data age is never checked at propose or apply time (only by the alerts job) | `modules/pricing/rules.ts:66`, `workflows/pricing/alerts.ts:41-42`, `lib/governance/catalogue.ts` (`price.apply` has no `max_data_age_s`) | Code | AG-012-02 |
| SEC-0915-32 | Low | An unapplied proposal with invented costs closes live margin alerts | `modules/pricing/service.ts:664-685`, `workflows/pricing/alerts.ts:136` | Agent-reported | AG-012-02 |
| SEC-0915-33 | Low | The CEO cycle checks pauses against an agent's first allowed action only | `lib/commerce-ceo/cycle.ts:54-65`, `lib/governance/agents.ts` (`ceo_planner`) | PoC | AG-011-02 |
| SEC-0915-34 | Low | Restore drill sandbox guard reads only `PGHOST`; `PGHOSTADDR` or `PGSERVICE` can point `dropdb` at a remote server | `scripts/ops/restore_test.py:67-77,476-480` | Code | AG-015-03a |
| SEC-0915-35 | Info | E-mail hash falls back to the committed dev key when `AC_ENVIRONMENT` is unset and `NODE_ENV` is not `production` | `lib/support-intake/email.ts:26-38` | Code | AG-010-02 |
| SEC-0915-36 | Info | Public contact form stores arbitrary third-party addresses; becomes a mail sender to any address once a live ack transport exists | `api/store/ac/support/contact/route.ts`, `lib/support-intake/ack.ts:87-93` | Code | AG-010-02 |
| SEC-0915-37 | Info | `handleContact` is not atomic (orphan case or contact on a mid-way error) | `lib/support-intake/intake.ts:95-184` | Code | AG-010-02 |
| SEC-0915-38 | Info | Erasure keeps support message bodies, which can hold personal data (disclosed in `RETENTION_NOTE`) | `modules/privacy-request/rules.ts:72-73`, `service.ts:609-615` | Code | AG-010-02 / owner |
| SEC-0915-39 | Info | Agents hold actions their rules never emit (`supplier_order.cancel`, `refund.request`, `price.propose`); the catalogue is not wired into governance, so agent calls fail closed today | `lib/governance/agents.ts:30-75`, `medusa-config.ts`, `modules/governance/service.ts:380-386` | Agent-reported | AG-011-02 |
| SEC-0915-40 | Info | A cycle stalled past its runtime can be dead-lettered while running, letting two cycles overlap (SUSPECTED) | `modules/commerce-ceo/service.ts:712-724`, `workflows/commerce-ceo/run.ts:157-166` | Agent-reported | AG-011-02 |
| SEC-0915-41 | Info | CEO objectives accept any `store_id`; an `sc_` fallback reads any sales channel | `workflows/commerce-ceo/sources.ts:70-81` | Agent-reported | AG-011-02 |
| SEC-0915-42 | Info | Pricing idempotency and history edge cases: key reuse with other payload returns 200, rollback key returns a closed proposal, no-op history rows, variant store ownership unchecked, `source_ref` free text | `modules/pricing/service.ts:315-330`, `workflows/pricing/propose.ts:201`, `apply.ts:122,197-209`, `rules.ts:439-445` | Agent-reported | AG-012-02 |
| SEC-0915-43 | Info | Marketing and order-ops observations: no four-eyes on plan, creative, campaign approval (extends -01); attribution claims need no click evidence; an approved creative cannot be revoked; order-ops risk screening always passes; fulfilment templates print the test banner in production | `workflows/marketing-ops/flows.ts:344-359`, `lib/marketing-ops/attribution.ts`, `workflows/order-ops/flows.ts:194-196`, `modules/notifications/templates/fulfilment/index.ts:190-191,221` | Agent-reported | AG-013-02, AG-009-04 |
| SEC-0915-44 | Info | Every new admin limiter keys on `clientIp`, not `clientIpKey` (extends SEC-0915-11) | `api/admin/ac/{privacy-requests,pricing,commerce-ceo,marketing,order-ops}/shared.ts` | Code | each package |

### Details, exploit paths and fixes

**SEC-0915-18 privacy request identity (High).** AV:N/AC:L/PR:N (a guest order costs one checkout; in simulation none), confidentiality and integrity high for the victim's support data. `handleContact` verifies `order_ref` + `token` through `verifyOrderAccess` and `recordVerification` stores `verified_order_token` with that order id. Nothing compares the order's e-mail with the request's address. `complete` then acts on `requesterContacts`, which selects every contact of the store with the request contact's `email_hash`. Path: the victim once wrote to support from `victim@x`. The attacker places their own guest order, then posts `POST /store/ac/support/contact {topic:"privacy_request", privacy_kind:"deletion", email:"victim@x", order_ref, token}` with their own order's token: 202, and the admin list shows the request as `verified_order_token`. `start` + `complete {resolution:"contact_data_erased"}` erases the victim's earlier contact. With `access`, `export` returns the victim's addresses and message bodies to whoever handles the reply; with `correction`, the victim's contacts get the attacker's address. The admin `verify` route has the same gap. The package's own HTTP spec verifies a request whose address differs from the order's (`support-intake.spec.ts`, "deletion" test), so this was not caught. PoC: `security-wave2-poc.spec.ts` "SEC-0915-18" fails at the `identity_state` assertion; run once as plain `it` without that assertion, the victim's first contact had `erased_at` set. Fix: at verification read the order's e-mail (`query.graph` `order.email`), HMAC it with `emailHash` and accept only when it equals the request contact's `email_hash`; otherwise record a failed check (`order_email_mismatch`). Add the regression to the package spec.

**SEC-0915-19 caller-supplied pricing limits (Medium).** `POST /admin/ac/pricing/proposals` takes `inputs.cost_model`, `inputs.rule_set` and `evidence.fee_schedule` from the body; `proposePrice` only checks they name the same store, variant, currency and market. `checkProposal` then judges margin floor, step, cooldown and min/max price against those values. An admin can send zero costs, `max_change_bp: 10000` and no `min_price_minor`, and a 90 % cut passes with a healthy-looking preview. Governance binds the prices but not the cost basis, so an approver (or autonomy level 4+) sees invented margins. Rollback reuses the origin proposal's inputs. PoC: `security-wave2-pure.spec.ts` "SEC-0915-19" shows the same cut refused with the fixture costs and accepted with zero costs (a demonstration; it does not flip by itself because the fix is in `proposePrice`). Fix: load cost model and rule set server-side per store and variant, or at least enforce a stored store rule set, and add a hash of the cost and rule snapshot to `applyParams` so an approval binds to it.

**SEC-0915-20 allow replayed after a failed write (Medium).** `applyProposal` authorises with the fixed key `price.apply:<proposal id>`. If `setStorePrices` throws and the price is unchanged, `releaseApply` returns the proposal to `proposed` and `confirm` is sent `failed`. Governance `authorize_` returns any stored decision for the key as `allow` without re-evaluating, and `confirm failed` does not void it. A later retry, after the owner paused `price_changes`, lowered autonomy or the approval expired, still gets `allow` and writes. A failed write is easy to cause: the per-store lock answers 423 `store_busy` to concurrent applies. Fix: per-attempt keys (`price.apply:<id>:<attempt>`), or have governance treat `confirm failed` as spending the stored decision so the next call re-evaluates. The second fix also protects other callers that reuse keys after a failure.

**SEC-0915-21 admin-made double opt-in (Medium).** `POST /admin/ac/marketing/consent/signups` (no `user: true`, so a secret API key works) returns `simulated_confirmation_token` while the mailer is the mock, and `POST .../consent/confirm` with that token records `double_opt_in_confirmation`. The person never takes part, yet the record reads as GDPR Art. 7(1) proof and the subject becomes eligible in `planAudience`. Today campaigns are simulation-only, but the consent rows persist and would be relied on later. PoC: "SEC-0915-21" (API key; final status `confirmed`). Fix: never return the token from an admin route; confirmation only through a storefront link endpoint (or a test-only flag); make the admin signup user-only; store `confirmed_via` and exclude admin-made confirmations from eligibility.

**SEC-0915-22 sweep window (Medium, spend monitoring).** `sweepCampaigns` lists active, paused, completed and cancelled campaigns `order by created_at desc limit 100` with no paging, then skips closed ones. Once 100 newer campaigns exist in those states, an older active campaign (up to 90 days) gets no drift detection, overrun pausing, completion or spend settlement through governance `confirm`. Simulated spend today. Fix: select only campaigns that still need work (`active`, or with a committed budget version), oldest `updated_at` first, and page through all of them.

**SEC-0915-23 API keys on privacy verify (Low).** `start`, `export`, `complete` and `reject` call `requireUser`; `verify`, create, list and read do not. A secret key can move requests to `verified` (combined with -18), burn the 3-failure lock, and read every requester address. PoC: "SEC-0915-23" (200, expected 403); control test confirms the four decision routes answer 403. Fix: `requireUser` on `verify`; redact `contact.email` for `system` actors on reads.

**SEC-0915-24 per-address lockout (Low).** Three accepted posts per 600 s per address hash, fail closed: anyone can keep a victim's address at 429, including for GDPR requests. Fix: apply the per-address limit only to acknowledgement sends (none exist yet), or accept and record the request but skip the ack when the address limit is hit.

**SEC-0915-25 notice double send (Low).** The claim is not re-checked before `mail.send`; if `prepare` plus governance take longer than `notice_lease_ms` (120 s), recovery finds no notification record, requeues, and a second sender sends attempt 2 while the first still sends attempt 1. Fix: conditional lease extension (`status='sending' and attempts=? and lease_until>now()`) immediately before `mail.send`, skip when it touches no row; or a recovery grace period longer than the slowest send path.

**SEC-0915-26 claims checker (Low).** No normalisation and narrow word lists: zero-width or soft-hyphen splits, "relieves pain", "boosts immunity", "detox", "anti-aging" and `$9.99` pass. A human approves each creative, which limits impact. PoC: "SEC-0915-26" (5 cases; control "Cures back pain" is blocked). Fix: NFKC and strip `\p{Cf}` before matching, add an `obfuscated_text` blocker when characters were stripped, widen the health and currency patterns.

**SEC-0915-27 subject keys (Low).** `msub_` + `sha256(store_id + "\n" + address)`; the store id is a public sales channel id, so anyone with read access and a candidate list re-identifies consent, suppression and audience rows. The comment says no personal data is stored; under GDPR this is pseudonymous data. PoC: "SEC-0915-27". Fix: HMAC with a server secret (as `SUPPORT_EMAIL_HASH_KEY` does for intake) and correct the comment.

**SEC-0915-28 notice re-send audit (Low).** Same class as SEC-0915-10: store `requeued_by`, and pass the admin as the governance actor when a person triggers the send.

**SEC-0915-29 unchecked approval id (Low).** `claimApply` stores `auth.approval_id ?? input.approval_id`; when governance allows on autonomy it never looks at the caller's value, so history can name an approval that does not exist. Fix: store only `auth.approval_id`.

**SEC-0915-30 stuck `applying` (Low, availability).** The governance request hash includes the actor, so a second admin gets `idempotency_conflict`; reject works only from `proposed`. Fix: an admin abandon path (`applying` to `stale` after re-reading the price), or leave the actor out of the hash for retries of one proposal.

**SEC-0915-31 cost age (Low).** `DEFAULT_COST_MAX_AGE_S` (7 days) is used only by alerts. Fix: check `cost_observed_at` against it at propose and apply, and give `price.apply` a `max_data_age_s` in the catalogue.

**SEC-0915-32 alert silencing (Low).** Alerts use the newest non-rejected proposal's inputs, so an unapplied proposal with invented costs (-19) resolves `margin_below_minimum`. Fix: base alerts on server-side costs or the last applied proposal.

**SEC-0915-33 CEO pause scope (Low).** `pauseScopeFor` uses `allowed_actions[0]`; `ceo_planner` is checked as `price.propose`, so an `advertising` pause does not stop it from filing `campaign.draft` approval requests (nothing executes). PoC: "SEC-0915-33" (control: a `price_changes` pause does stop it). Fix: paused if any allowed action is paused, and re-check before each `requestApproval`.

**SEC-0915-34 drill guard (Low, operator error).** `check_sandbox` checks the database name pattern (`ac_restore_*`) and `PGHOST` only. libpq also honours `PGHOSTADDR` and `PGSERVICE`, so with `PGHOST` unset and either of those pointing at a shared server, `dropdb ac_restore_x` runs there. The name pattern limits the blast radius to databases named `ac_restore_*`. Fix: refuse when `PGHOSTADDR`, `PGSERVICE` or `PGSERVICEFILE` is set (or pass `-h` explicitly from the checked value), and add a test.

**SEC-0915-35 to -44 (Info).** -35: refuse the dev key unless `AC_ENVIRONMENT` is explicitly `development` or `test`, matching PR 101's rule for unset values. -36: add a captcha or proof of work and a per-store cap before any live ack transport. -37: one transaction or a compensating workflow. -38: owner decision on redacting message bodies on erasure. -39: cut `allowed_actions` to what the rules emit before wiring `agentActionsMap()`. -40: lease or heartbeat on the cycle and a unique open decision per (store, agent, trigger). -41: require `store_launch.getStore` to succeed. -42: request hash with idempotency keys (409 on mismatch), store-prefixed keys, skip closed proposals for the rollback key, no-op history when the price already matches, variant ownership check. -43: four-eyes as proposed for -01; click or time-window evidence for attribution; a revoke path for creatives; a real risk screen before supplier routing; environment-dependent banner. -44: switch to `clientIpKey`.

## Lead fixes PR 101 (`2ff9281`)

- `acEnvironment` maps unknown values (`Staging`, `prod`, `stage`, `"PRODUCTION "`) and an unset value on a `NODE_ENV=production` host to `misconfigured`; unset elsewhere stays `development`.
- `evaluate` denies `environment_misconfigured` at step 6; steps 0 to 5 only ever deny, so no path allows before it. `defaultConnectorRegistry` gives no connectors in `misconfigured`.
- `run.ts` in AG-011-02 maps every non-production value to `simulation`, which the policy then denies in `misconfigured`: consistent.
- HTTP `testMatch` widens to `integration-tests/http/**/*.spec.[jt]s`, so CI now runs the security specs (closes SEC-0915-13).
- Consequence for phase 1: in `security-pure.spec.ts` the `it.failing.each` for SEC-0915-02 will report "failing test passed" once PR 101 is on the branch, and must become a plain `it` (expect `misconfigured`). This file adds that regression ("SEC-0915-02 regression"), which runs only where `misconfigured` exists.

Verdict: SEC-0915-02 fixed. Remaining related gap: -35 (support intake reads `AC_ENVIRONMENT` itself).

## Confirmed safe

| Area | What was checked | Evidence |
|---|---|---|
| Public contact route | IP limit per IPv4 or IPv6 /64 (`clientIpKey`) counted before validation, fail closed; 16 kB body limit; strict schema; store only from the publishable key; constant 202 for accepted, honeypot and duplicate | `api/store/ac/support/contact/route.ts:54,73,146`, `api/store/ac/support/shared.ts:15-22`, `lib/support-intake/schema.ts` |
| Ack template injection | Address regex excludes whitespace and CR/LF; templates never include customer text; HTML escaped; reference and date pattern-checked | `lib/support-intake/schema.ts:17-18`, `templates.ts:82-129` |
| Privacy state machine | received to verified to in_progress to completed or rejected only; export needs in_progress; `export_provided` needs an export; terminal states closed; rows locked `FOR UPDATE`; events append-only by trigger | `modules/privacy-request/service.ts:435-458,528-533,601-606,771-773`, `rules.ts:162-193`, migration `Migration20261211182507.ts` |
| Price apply | No write without `allow`; approval bound to store, variant, region, currency, expected and new price; conditional claim; per-key lock and re-read; unique `proposal_id` in history; live `price.apply` denied outside production | `workflows/pricing/apply.ts:77-138`, `modules/pricing/rules.ts:150-166`, `lib/governance/policy.ts` |
| Competitor data | No network code; strict zod rows, capped, filtered, never used by apply | `workflows/pricing/competitors.ts:33-77` |
| CEO autonomy | Cycle only records decisions and requests approvals, never `authorize`s or executes; jobs off unless `COMMERCE_CEO_SCHEDULE=on`; per-store advisory lock on cycles; state is integer counts only, no customer text | `workflows/commerce-ceo/run.ts:124,178-226`, `schedule.ts:22-24`, `modules/commerce-ceo/service.ts:706-739`, `sources.ts:84-140` |
| Marketing spend | Activation, budget and resume call `authorize` and act only on `allow`; daily amount, window, version and purpose bound into the hash; only mock adapters and mailer exist; campaign kind fixed to `simulation` | `workflows/marketing-ops/flows.ts:218-227,567-599,898-929`, `sources.ts:73-113`, `modules/marketing-ops/service.ts:691` |
| Consent and suppression | Suppression checked first and never removed; audience re-checked before activation; an order is never consent; consent steps serialised by advisory lock | `lib/marketing-ops/consent.ts:71-82,182-195`, `flows.ts:528-543`, `modules/marketing-ops/service.ts:941,1055-1073` |
| Order-ops notices | Recipient from the Medusa order at send time; unique dedupe key; conditional claim and finish; governance `customer_message.send` before every send; escaped templates, https-only URLs | `workflows/order-ops/deps.ts:156-179,247-250`, `notices.ts:122-162`, `modules/order-ops/service.ts:717-719,798-845`, `modules/notifications/templates/fulfilment/index.ts:144-160` |
| Order-ops state machine and subscribers | Side states left only by an admin to `recorded_status`; subscribers use only the order id and re-read payment; dedupe marker in the same transaction | `workflows/order-ops/flows.ts:163-188,445-460`, `modules/order-ops/service.ts:343-379,629-646` |
| Admin authz | Every new mutating decision route needs an existing admin user (API keys 403) except the items listed in -21 and -23 | `requireUser` in each package `shared.ts`; PoC control test for privacy decisions |
| Store isolation | Every new service query filters on `store_id`; generated CRUD writers removed or throwing | each new `modules/*/service.ts` |
| SQL injection | All `execute` calls bind values; interpolation only of constant fragments, `?` lists and integer-forced `limit`/`offset` | grep of `execute(` in the six new module services |
| Restore drill | Fixed argv (no shell), database name pattern `ac_restore_[a-z0-9_]`, umask 077 temp directory, dump removed, `--no-owner` | `scripts/ops/restore_test.py:41,58-61,476-480` (see -34 for the host gap) |
| Secrets | No secrets in `.env.example`, `medusa-config.ts` or docs additions | diffs listed in Scope |
| Dependencies | No wave 2 package changes `package.json` or `pnpm-lock.yaml`; the phase 1 audit (0 high, 0 critical) stands | diffs listed in Scope |

## Proof-of-concept tests and how to run them

- `apps/backend/integration-tests/http/security/security-wave2-pure.spec.ts`: no server (SEC-0915-19, -26, -27, -33, and the SEC-0915-02 regression).
- `apps/backend/integration-tests/http/security/security-wave2-poc.spec.ts`: local Medusa test server and database (SEC-0915-18, -21, -23, plus the privacy decision-route control).

Each block runs only when its package is in the tree, so both files are safe on `main` and on any single package branch. From `apps/backend`, with local Postgres and Redis:

```
DB_HOST=localhost DB_USERNAME=postgres DB_PASSWORD=<local> REDIS_URL=redis://localhost:6379 \
TEST_TYPE=integration:http NODE_OPTIONS="--experimental-vm-modules --max-old-space-size=4096" \
pnpm exec jest --runInBand --forceExit --testMatch '**/integration-tests/http/security/security-wave2-*.spec.ts'
```

Results on 2026-12-11, Node 26.15.0, Postgres 16, each package branch with the two specs copied in (AG-010-02 also merged with `main` `4076b02`, clean):

| Tree | Ran | Result |
|---|---|---|
| AG-010-02 + main | -18, -23 (`it.failing`), privacy control | 3 passed |
| AG-013-02 | -21 (`it.failing`), -26 (5 cases plus control), -27 | pure 7 passed, HTTP 1 passed |
| AG-011-02 | -33 (`it.failing`), control | 2 passed |
| AG-012-02 | -19 demonstration | 1 passed |
| PR 101 (`2ff9281`) | SEC-0915-02 regression | 6 passed; HTTP file all skipped |

Every `it.failing` was also run once as a plain `it` to check that it fails at the intended assertion and not in setup: -18 at `identity_state` (and, with that line removed, at the victim contact's `erased_at`), -23 at status 200 vs 403, -21 at `consent` `confirmed`, -26 at `passed` for all 5 cases, -27 at the recomputed key, -33 at `isPausedBy`. `tsc --noEmit` on the PR 101 tree with both specs: 0 errors. Prettier applied.

## Change log
- 2026-12-11: first version (seven packages; AG-009-03 and AG-014-01 pending).
