# PROMPT-005 research security review (F-3)

Status: done, awaiting lead acceptance
Owner: CEO (worker thread "Redo the research security review", task AG-005-F3)

Date: 2026-12-11 (UTC). This review replaces the lost research security review (findings R-L1 and R-L2; see [FINAL-REPORT.md](FINAL-REPORT.md), item F-3). It covers the code on `main` at `408f1bc`. Contract: [product-lifecycle.md](../../../architecture/product-lifecycle.md) section 5.2.

## Scope

- Routes `apps/backend/src/api/admin/ac/research/**` (8 handlers and `shared.ts`) and their limiter entry in `src/api/middlewares.ts`.
- `src/lib/research/*` (run, medusa wiring, inputs, score, report, rules), `src/modules/product-research/`, and the CLIs `src/scripts/research-{generate,score,report}.ts`.
- `GET /admin/ac/suppliers/research-export` was read briefly. It belongs to the supplier module.

Areas checked: authorisation, injection, SSRF, data exposure, rate limits and audit.

## Verdict

**There are no High or Medium findings, so no code fix was needed.** There are 5 Low findings and 4 informational notes. R-L1 is confirmed fixed. R-L2 is still open as RS-L2 (the F-2 policy question).

## Findings

| ID | Severity | Finding | Evidence | Recommendation |
|---|---|---|---|---|
| RS-L1 | Low | A deleted admin user can still record an assumption while their token is valid. `requireUser` (`shared.ts`) checks only `auth_context.actor_type === "user"`, but approvals also re-check that the user exists and is not deleted (`lifecycle/service.ts` `decideApproval`). The assumption is then attributed to a user who no longer exists. This is a platform-wide Medusa property for every admin route; the research-specific effect is a score input attributed to a removed operator. | **Independently reproduced**: `integration-tests/http/research-security.spec.ts` "RS-L1" got 201 after `deleteUsers`. That test is pinned as `it.failing` and flips once fixed. | In `requireUser`, resolve `Modules.USER` and refuse a missing or deleted user with 403, as approvals do. |
| RS-L2 | Low | Assumption `note` is free text of up to 500 characters, stored verbatim and returned in candidate detail. Only a comment asks for "no personal data". This is the same issue as R-L2 and F-2. | Code read: `shared.ts` `assumptionBody`. Notes do not appear in reports (`report.ts` notes are fixed strings). | Owner or lead decision: switch to fixed reason codes, as approvals (#61) and measurement entries (8.1) do, or record the operator policy. |
| RS-L3 | Low | The audit trail is partial. Lifecycle transitions record the actor, and assumptions record `entered_by`. Report creation, score rows, and candidate `status` and `duplicate_of` updates record no actor, so a score run that changes no lifecycle state leaves no trace of who ran it. | Code read: `run.ts` `createReport`, `scoreCandidates`, `syncDuplicates`; model `research_report` has no actor field. | Add `created_by` to `research_report` and `research_score` (a migration) when the module is next changed. |
| RS-L4 | Low | Write amplification. Generate, score and report without IDs process every candidate. Score appends one row per candidate on every call, even when the input fingerprint is unchanged. Any admin or any secret API key may call them, 60 times a minute per IP, so a leaked agent key can grow `research_score` quickly. | Code read: `run.ts` `scoreCandidates` (`addScore` before the `changed` check). The limiter covers these routes: **independently reproduced** by the new spec (429 on all 9 route forms). | Skip `addScore` when the fingerprint equals the latest score's, or lower a separate limit for the write routes. |
| RS-L5 | Low (**Inferred**, not tested) | There is no run lock. Two concurrent score or generate runs read the same lifecycle state; the second transition fails the lifecycle gate (409) partway through, leaving a partial run. The gates should keep integrity, but the second caller gets an error after writing some score rows. | Code read: `run.ts`; gates in `lifecycle/service.ts`. | Take an advisory lock per run (as the governance, validation and supplier-order modules do) or answer 423 while a run is active. |

### Informational

- **R-L1 fixed.** The CLI actors `cli-research-generate` and `cli-research-score` match the lifecycle ID pattern, and `research.spec.ts` covers both CLIs. This is **Independently reproduced** from code and the existing test.
- **Authorisation.** Every route answers 401 without admin auth or with a publishable key, and nothing is served under `/store`. A secret API key gets 403 on assumptions. Existing `research.spec.ts` tests cover these cases. A secret key may run generate, score and report as actor `agent`, as section 5.2 allows.
- **Injection and SSRF.** No research code issues raw SQL; it uses module service filters only. Route IDs must match `^[A-Za-z0-9_]{1,64}$`, and bodies are `z.strictObject` schemas. There is no outbound network call: grep finds no `fetch`, `http`, `axios` or other client in `lib/research`, the module or the CLIs, so there is no SSRF surface. Neither research scoring nor the AI library calls out.
- **Data exposure.** Responses carry candidate, score and report rows with internal IDs and enum reasons only. No customer data is in the research tables. Error bodies are coded, unknown errors are rethrown to Medusa's handler, and `parseBody` messages are capped at 300 characters. `?format=text` is sent as `text/plain; charset=utf-8` without `X-Content-Type-Options: nosniff`. Its values are internal IDs, enum codes and supplier link `last_result` or quarantine codes, so the risk is negligible. The header would be an inexpensive addition.

## Tests

- New: `apps/backend/integration-tests/http/research-security.spec.ts` (real Postgres, Redis and Medusa). Run with `TEST_TYPE=integration:http jest integration-tests/http/research-security.spec.ts`: **2 passed** (the RS-L1 `it.failing` pin plus the limiter coverage check). This is **Independently reproduced** in the cloud container on 2026-12-11.
- `research.spec.ts` and unit suites were not re-run, because no product code changed.

## Not covered

- Medusa's own admin authentication and session handling, which is the platform's responsibility.
- Load testing of RS-L4. RS-L5 was not exercised.

## Follow-up (task/AG-005-F3b-research-lows)

- RS-L1 fixed: `requireUser` (assumptions) and the new `requireActiveActor` (generate, score, report create) refuse a deleted admin user with 403. `requireActiveActor` passes only an existing user or a secret API key (`api-key`). Any other actor type, or a missing auth context, gets 403 (fail closed; IR-W2-23 fix round). The RS-L1 test posts to all four write routes with a deleted user's token and expects 403 each time. It also checks that a secret key can still generate (200) and create a report (201). Targeted run after the fix round: `research-security.spec.ts` and `research.spec.ts`, 6 passed (cloud, real Postgres and Redis).
- Informational nosniff: `?format=text` now sends `x-content-type-options: nosniff`. The RS-L1 test asserts the header.
- Not done: RS-L2 (owner decision), RS-L3 (needs a migration), RS-L4 (changes score history semantics), RS-L5 (needs a lock design).
