# PROMPT-009..015 security review (AG-015-03b)

Status: draft, awaiting lead review
Owner: CEO (lead thread "Run the PROMPT-009 to 015 programme"); author AG-015-03b

Adversarial review of the code PROMPT-009..015 wave 1 adds, as merged on `claude/prompt-009-015-wave-1` at `2890d4b` (diff against `main` `8a84524`). Scope, threat areas and rules: [AG-015-03b brief](../../org/reports/PROMPT-009-015/briefs/AG-015-03b-brief.md). Wave 2 packages are not reviewed yet; each gets a delta section here as it lands on the integration branch.

No product code was changed. Every test ran against the local test server, local Postgres 16 and local Redis only. No external scanning, network targets or spending.

## Summary

| Severity | Count | IDs |
|---|---|---|
| Critical | 0 | |
| High | 0 | |
| Medium | 4 | SEC-0915-01, -02, -03, -04 |
| Low | 7 | SEC-0915-05 to -11 |
| Info | 6 | SEC-0915-12 to -17 |

Overall, the wave 1 code holds against the main threat areas. Every mutating decision route requires a signed-in admin user (API keys get 403). SQL is fully parameterised. Approvals are bound to a hash of their payload and are consumed once under a row lock. Budgets are locked before they are summed. Ledger and exception tables are append-only by trigger, and money is checked as safe integers everywhere. The medium findings are a missing four-eyes rule, a fail-open environment default, and two integration defects in the supplier submit call to governance, which only show with the real governance module (the wave 1 supplier specs use a fake port).

Evidence classes: **PoC** = a committed test reproduces it (open findings use `it.failing`, so the suite stays green and flips when fixed). **Code** = verified by reading the cited lines, no PoC.

## Findings

| ID | Sev | Title | Where (`apps/backend/src/...`) | Evidence | Owner package |
|---|---|---|---|---|---|
| SEC-0915-01 | Medium | Requester can approve their own approval request | `modules/governance/service.ts:1298-1352` (`decide_`) | PoC | AG-011-01 governance |
| SEC-0915-02 | Medium | Unknown `AC_ENVIRONMENT` value becomes `production`, the only environment that allows live effects | `lib/ops/governance-port.ts:111-125`, `lib/governance/policy.ts:377-382` | PoC | CEO (`src/lib/ops` is frozen) |
| SEC-0915-03 | Medium | Supplier submit omits `data_observed_at`; real governance denies every submit as `stale_data` | `workflows/supplier-orders/flows.ts:264-285`, `lib/governance/catalogue.ts` (`max_data_age_s: 900`), `lib/governance/policy.ts:325-327,366` | PoC | AG-009-01 supplier orders |
| SEC-0915-04 | Medium | Supplier submit sends the market upper case; market-scoped autonomy settings never match | `workflows/supplier-orders/flows.ts:269`, `modules/governance/rules.ts:22`, `lib/governance/policy.ts:155-160` | PoC | AG-009-01 (and AG-011-01 to normalise) |
| SEC-0915-05 | Low | Support escalation signals can be hidden with invisible characters | `lib/support/classify.ts:25-35` (`normalise`) | PoC | AG-010-01 support |
| SEC-0915-06 | Low | After the identity lock, drafts still use the earlier verified order | `modules/support/service.ts:797-800`, `lib/support/pipeline.ts:88`, `checkEvidence` | PoC | AG-010-01 support |
| SEC-0915-07 | Low | Two maximal admin adjustments make the order's entry listing fail | `lib/finance/totals.ts:82-84`, `api/admin/ac/finance/shared.ts:33-36` | PoC | AG-009-02 finance |
| SEC-0915-08 | Low | Exception with `approval_required: true` can be dismissed without an approval | `modules/ops-exception/service.ts:325-343` | PoC (contract unclear) | AG-009-02 / CEO contract |
| SEC-0915-09 | Low | `decision_ref` owner gates check format only; any admin can type `D-999` | `modules/governance/rules.ts:20,116,146` | Code | AG-011-01 / CEO |
| SEC-0915-10 | Low | Shipment and status writes drop the admin's identity from the audit trail | `api/admin/ac/supplier-orders/[id]/shipments/route.ts:19`, `.../status/route.ts:18`, `modules/supplier-order/service.ts:2094` | Code | AG-009-01 |
| SEC-0915-11 | Low | New admin limiters key on the full IPv6 address, not the /64 (R-028) | `api/admin/ac/{support,finance,exceptions,governance,supplier-orders}/shared.ts` (`key: clientIp`) | Code | each package (pattern predates wave 1) |
| SEC-0915-12 | Info | Shipment `idempotency_key` reuse with a different payload returns the first parcel (200), not 409 | `modules/supplier-order/service.ts:1745-1757` | Code | AG-009-01 |
| SEC-0915-13 | Info | `integration-tests/http/security/**` is outside the HTTP `testMatch`, so CI does not run these PoCs | `apps/backend/jest.config.js` (`http/*.spec`) | Code | CEO (config) |
| SEC-0915-14 | Info | Store key is a data partition, not an access check; governance reads return all stores when `store_id` is omitted | `api/admin/ac/support/shared.ts:79-109`, `modules/governance/service.ts:1250,1315,1563` | Code | by design (contract 12) |
| SEC-0915-15 | Info | Ledger idempotency keys are global; an admin could squat a key a future system writer will use | `modules/finance-ledger/service.ts:184,540-573`, `api/admin/ac/finance/shared.ts:31` | Code, SUSPECTED (no system writer yet) | AG-009-02 |
| SEC-0915-16 | Info | Approval `evidence` is stored and returned unredacted; redaction checks values, not keys | `lib/governance/redact.ts:41`, `modules/governance/service.ts:1183` | Code | AG-011-01 |
| SEC-0915-17 | Info | Append-only triggers do not bind the table owner (DROP/DISABLE TRIGGER, `session_replication_role`) | `modules/finance-ledger/migrations/Migration20261211164431.ts:51-68` | Code | CEO (deployment DB role) |

### Details, exploit paths and fixes

**SEC-0915-01 self-approval (Medium).** CVSS-style: AV:N/AC:L/PR:H/UI:N, integrity high (the approval step stops being a second pair of eyes). `decide_` checks store scope and cancel rights but never compares the approval's `actor_type/actor_id` with the deciding admin. Path: admin U triggers a governed action (for example `POST /admin/ac/supplier-orders/:id/submit`), gets `approval_required` with id A, then `POST /admin/ac/governance/approvals/A/decide {"decision":"approved"}` returns 200, and the retry with `approval_id=A` is `allow`. PoC: `security-poc.spec.ts` "SEC-0915-01" runs that chain with `supplier_order.cancel` and confirms the final `allow`. Fix: in `decide_`, for approved, rejected and revision_requested, return 403 `self_approval_forbidden` when `row.actor_type === "admin" && row.actor_id === actor.id`. If a single-owner setup needs self-approval, make it an explicit setting with a decision ref. The contract (6.3) is silent; propose adding the rule in v1.4.

**SEC-0915-02 environment fail-open (Medium).** Needs a misconfiguration, but the effect is live spending from a non-production host. The comment says an unknown value is treated as "the most restrictive setting". For simulation that is true. For live external or financial effects, `production` is the only environment where `policy.ts` step 6 allows them. `AC_ENVIRONMENT=Staging`, `prod` or `"production "` (trailing space) all resolve to `production`. PoC: `security-pure.spec.ts` "SEC-0915-02". Fix: map unknown values to a fifth state that denies both live and simulation effects (or refuse to boot), and correct the comment in `.env.example`. Related: unset means `development`, so a production host that forgets the variable runs every supplier on the simulation connector (`lib/supplier-orders/registry.ts:44-47`); also refuse to boot when `NODE_ENV=production` and `AC_ENVIRONMENT` is unset.

**SEC-0915-03 missing `data_observed_at` (Medium, availability; fails closed).** The catalogue gives `supplier_order.submit` a 900 s data age limit and the policy treats a missing value as stale. With the real governance module every submit, simulation included, is denied `stale_data`, the order goes to `blocked_by_policy` and a `governance_denied` exception opens. Contract 12 already says governance calls carry `data_observed_at`. The wave 1 supplier HTTP spec registers a fake governance port, which is why this was not caught. PoC: "SEC-0915-03" calls the real module with the exact request shape from `flows.ts` (denied `stale_data`), and the control with `data_observed_at` is allowed. Fix: pass the offer/stock observation time stored with the routing decision, and add an HTTP spec that submits with the real governance module.

**SEC-0915-04 upper-case market (Medium, policy-scope bypass once -03 is fixed).** `destination_country` is stored as `NL`; autonomy settings only accept lower-case markets; matching is strict equality. A stricter `market: "nl"` rule (lower level or lower cap) never applies, so the broader rule auto-allows. PoC: "SEC-0915-04" (`effectiveSetting` with `market: "NL"` skips the nl rule). Fix: send `order.destination_country.toLowerCase()` and have governance validate `req.market` against `MARKET` (deny on mismatch) so other callers cannot repeat it.

**SEC-0915-05 classifier evasion (Low).** Requires a customer message; drafts still need human approval, so impact is a missed escalation or priority. `normalise` strips only combining accents. `charge​back` and `law­yer` raise no signal. PoC: "SEC-0915-05". Fix: strip `\p{Cf}` (format characters, incl. zero-width and soft hyphen) in `normalise`, optionally fold common look-alikes, and add an `obfuscated_text` signal that escalates when format characters were removed.

**SEC-0915-06 identity lock (Low).** A case verified for order A, then failed three times, is escalated `identity_uncertain` and locked (409), yet `POST .../drafts` still adds order A's status and evidence `order:<id>:status`. PoC: "SEC-0915-06". Fix: in `generateDraft`, use `verified_order_id = null` when `escalation_reasons` contains `identity_uncertain`, and make `checkEvidence` refuse order refs on such a case.

**SEC-0915-07 totals overflow (Low, availability, admin only, recoverable by correction).** Each entry is a safe integer, but two `9007199254740991` adjustments make `sumMinor` throw, and the GET listing for that order answers 400 instead of listing the entries. PoC: "SEC-0915-07". Fix: a business ceiling on `amount_minor` (for example 1e11 minor units) in the admin schema and `record`, and return totals as `null` with an `overflow` flag instead of failing the listing.

**SEC-0915-08 approval-required exceptions (Low, needs a contract decision).** `close_` ignores `approval_required`. `budget_overrun` exceptions are opened with `approval_required: true`, and any admin user can dismiss them with `accepted_risk`. PoC: "SEC-0915-08". Fix: either require a consumed governance approval id to close such an exception, or state in contract 4.6 that `approval_required` is advisory. Closing changes only the queue, not money.

**SEC-0915-09 `decision_ref` format only (Low).** Any admin can set autonomy level 5 or raise a real budget with an invented `D-999`. Admins are trusted, but the field is meant to stand for an owner decision. Fix: validate against the decisions register (a generated allow-list) or require a separate owner role.

**SEC-0915-10 shipment audit actor (Low, repudiation).** The routes call `requireUser` and then drop the user; the service records `system/supplier_order_admin_shipment`. A false "delivered" cannot be traced to an admin. Fix: pass the actor into `recordShipment`/`recordShipmentStatus` and store it on the status event and transition.

**SEC-0915-11 IPv6 limiter key (Low).** `clientIp` instead of `clientIpKey` lets a client rotate addresses inside its /64 to reset the 60/min admin limits. The store routes already use `clientIpKey`. Fix: switch the new limiters (and the older admin ones) to `clientIpKey`.

**SEC-0915-12 to -17 (Info).** -12: store a request hash with the shipment key and answer 409 `idempotency_key_reused` on a mismatch. -13: widen `testMatch` to `integration-tests/http/**/*.spec.[jt]s` so CI runs the PoCs; until then run them with the command below. -14: before any per-store admin roles exist, resolve the actor's allowed stores and make `store_id` required on governance reads. -15: prefix admin ledger keys server-side (`admin:<store>:<key>`) before system writers arrive. -16: run `redactParams` on `evidence` and scan key text for e-mail and phone patterns. -17: run the application under a database role that does not own the ledger, exception and governance tables.

## Confirmed safe

| Area | What was tried | Evidence |
|---|---|---|
| Admin authz | Every mutating route (exceptions, finance, governance, supplier-orders, support decisions) needs `actor_type === "user"` and an existing user; API keys and deleted users get 403 | `requireUser` in each `shared.ts` (for example `api/admin/ac/governance/shared.ts:126-149`); existing specs plus the route table from this review |
| Approval replay | One approval, four keys (one sequential, three concurrent) and a different resource: only the first is allowed | PoC "confirmed safe" in `security-poc.spec.ts`; `modules/governance/service.ts:550-561,615`, `lib/governance/policy.ts:216-239` |
| Approval binding | Hash covers amount, currency, resource and params; canonical JSON rejects floats, Dates, undefined | `lib/governance/canonical.ts:16-101`; PoC in `security-pure.spec.ts` |
| Budget races | Accounts locked `FOR UPDATE` in id order before summing; BigInt comparison | `modules/governance/service.ts:684-715` |
| Idempotency across stores | Store is part of the request hash; a key collision is `idempotency_conflict` | `modules/governance/service.ts:454-495` |
| Exactly-once supplier send | Row lock, conditional insert, partial unique index, lease, 3-attempt cap, settle window before trusting `absent` | `modules/supplier-order/service.ts:853-979,1476-1492`; existing parallel-submit spec |
| SQL injection | All `execute` calls bind values; interpolation only of constant fragments and placeholder lists | grep of `execute(` in the four new module services |
| CSV injection | `= + - @ \t \r` prefixed with `'`, then RFC-quoted; admin refs are regex-limited | `lib/finance/csv.ts:32-37`; PoCs in both spec files (export of `-cmd`) |
| Append-only | BEFORE UPDATE/DELETE and TRUNCATE triggers; generated writers disabled | ledger and exception migrations; `modules/finance-ledger/service.ts:161-198`, `modules/ops-exception/service.ts:152-161` (see -17 for the owner caveat) |
| Money | Safe-integer checks on input, read and BigInt sums; direction per kind; totals per currency; no float maths or `parseFloat` | `lib/ops/money.ts:126-131`, `lib/finance/entries.ts:181-213`, `lib/pricing/int.ts:21` |
| Support prompt injection | Customer text never picks a tool, template or action, and is never copied into a draft; no send code exists | `lib/support/tools.ts:34-50,230-240`, `lib/support/draft.ts:345-420`, `modules/support/service.ts:984-990` |
| Support identity | Order data only after a verified guest token, same store, constant-time hash compare, token not stored | `lib/support/identity.ts:43`, `modules/order-access/service.ts:94-106` |
| Draft approval | Conditional on case, store, direction and not rejected; replay 409; other case 404 | `modules/support/service.ts:986-988,1041-1043` |
| Untrusted supplier data | Strict zod schemas; tracking URL https, port 443, no credentials, allow-listed host | `lib/supplier-orders/schemas.ts`, `lib/supplier-orders/carriers.ts:41-65` |
| Personal data | Events pass `assertEventSafe`; ledger, CSV and exceptions hold ids, codes and amounts only; no logger calls with customer data | `modules/ops-exception/rules.ts:134-159`, `modules/supplier-order/service.ts:2346-2401` |
| Middleware coverage | `/*` matchers also cover `entries.csv` and nested routes; every new route sits behind admin auth and a fail-closed limiter | `api/middlewares.ts:79-101` |
| Simulation vs live | Simulation denied in production; live external effects denied outside production; stored `connector_kind` must equal the registry's | `lib/governance/policy.ts:370-382`, `workflows/supplier-orders/flows.ts:240` (see -02 for the unknown-value gap) |
| Secrets | `.env.example` and `medusa-config.ts` additions hold no secrets | diff `8a84524..2890d4b` |

## Dependency audit

`pnpm audit --json` on 2026-12-11 at `2890d4b`, 1,490 dependencies: 0 critical, 0 high, 1 moderate, 0 low. Summarised with `scripts/security/audit_summary.py`:

| Severity | Package | Vulnerable | Path | Title |
|---|---|---|---|---|
| moderate | glob | <=14.0.5 | apps__backend>jest>@jest/core>@jest/reporters>glob | Absolute `ignore` pattern bypassed when root/cwd contains braces |

Dev-only (Jest reporter), not reachable at runtime; leave it to Dependabot.

## Proof-of-concept tests and how to run them

- `apps/backend/integration-tests/http/security/security-pure.spec.ts`: no server (SEC-0915-02, -04, -05, plus regression guards).
- `apps/backend/integration-tests/http/security/security-poc.spec.ts`: local Medusa test server and database (SEC-0915-01, -03, -06, -07, -08, plus replay and CSV guards).

From `apps/backend`, with local Postgres and Redis:

```
DB_HOST=localhost DB_USERNAME=postgres DB_PASSWORD=<local> REDIS_URL=redis://localhost:6379 \
TEST_TYPE=integration:http NODE_OPTIONS="--experimental-vm-modules --max-old-space-size=4096" \
pnpm exec jest --runInBand --forceExit --testMatch '**/integration-tests/http/security/*.spec.ts'
```

Result at `2890d4b`: 2 suites, 21 tests passed (9 `it.failing` open findings fail as expected, 12 controls and guards pass). Each `it.failing` was also run once as a plain `it` to check it fails at the intended assertion, not in setup: all 6 HTTP findings failed exactly there, and the SEC-0915-01 run showed the full chain ending in `allow`.

`scripts/security/audit_summary.py` (stdlib) has tests in `scripts/tests/test_security_audit_summary.py`.
