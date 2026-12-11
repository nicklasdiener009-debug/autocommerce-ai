# PROMPT-005 stage report: Product Research and Discovery Engine

Status: final draft, written after the stage, waiting for the owner's acceptance
Owner: CEO (lead session)

Date: 2026-12-11. All times are UTC. PROMPT-005 is stage 2 of the integrated programme PROMPT-004..008 ([programme baseline](../PROMPT-004-008/programme-baseline.md)). Contract: [product-lifecycle.md](../../../architecture/product-lifecycle.md) sections 5 and 6 (v1.0 frozen in #58, section 5.1 amended to v1.1 in #62).

This report was written on 2026-12-11, ten days after most of the work, by a new session after the owner lost the Claude account that ran the stage. The old account's conversations, project files and checklist artifacts are not reachable. Every statement below carries one of these labels:

- **Recovered:** read in this session from a durable record: the GitHub PRs and their check runs, PR comments, issue #63 (the Claude–Codex handoff), or files on `main`. The source is linked.
- **Re-verified:** run or traced in this session at `main` `d3b9de3` (section 4).
- **Inferred:** a conclusion from the recovered records that no record states directly. Treat it as a GUESS until someone confirms it.
- **Not recovered:** a record that is known to have existed but cannot be read now.

## 1. Outcome
**Recovered.** PROMPT-005 delivered, on `main`:

1. A shared `lifecycle` module (`apps/backend/src/modules/lifecycle/`): the append-only `lifecycle_event` table with gate checks, `approval` records that only a signed-in admin user can decide, admin routes under `/admin/ac`, and the idempotent `lifecycle:backfill` CLI for states 1-2 ([#61](https://github.com/nicklasdiener009-debug/autocommerce-ai/pull/61)).
2. A `product_research` module and the pure `research-v1` scorer (`src/modules/product-research/`, `src/lib/research/`): candidate generation (lifecycle 2 → 3), scoring with evidence classes (3 → 4, and 4 → 3 → 4 on a supplier data change), disqualifiers, operator assumptions, ranked reports, admin routes under `/admin/ac/research`, and the CLIs `research:generate`, `research:score` and `research:report` ([#65](https://github.com/nicklasdiener009-debug/autocommerce-ai/pull/65)).
3. The AI abstraction `src/lib/ai/`, disabled by default (section 6 of the contract). Nothing imports it.

Research inputs come only from PROMPT-004 supplier data and operator assumptions. There is no web scraping, no market data and no AI call. Demand, competition and conversion are always `unknown` in v1, and safety, legal and IP status is always "not checked", so no v1 score can reach `high` confidence. A research score is a ranking aid, not a demand forecast.

**Readiness: READY WITH DISCLOSED EXCEPTIONS** (section 8). One review finding on duplicate grouping was open when #65 merged and is still open (F-1).

## 2. Merged work
**Recovered** from the GitHub API. All four PRs merged with a merge commit (two parents) by the repository owner's account.

| PR | Content | Reviewed head | Merge commit | Merged |
|---|---|---|---|---|
| [#58](https://github.com/nicklasdiener009-debug/autocommerce-ai/pull/58) | Contract v1.0: sections 5 (lifecycle module, research) and 6 (AI) frozen | `44149fd` | `1866abe` | 2026-12-01 13:54 |
| [#62](https://github.com/nicklasdiener009-debug/autocommerce-ai/pull/62) | Contract v1.1, section 5.1 after the #61 reviews (approval binding, one-shot consumption, 30-day expiry cap, real admin decider) | `cc59f16` | `45c9478` | 2026-12-01 18:53 |
| [#61](https://github.com/nicklasdiener009-debug/autocommerce-ai/pull/61) | AG-005-01 lifecycle module, approvals, admin routes, back-fill (+3163 lines, 22 files, 15 commits, Claude and Codex) | `bd16e24` | `e9a08a6` | 2026-12-01 19:02 |
| [#65](https://github.com/nicklasdiener009-debug/autocommerce-ai/pull/65) | AG-005-02 research module, `research-v1` scoring, reports, AI abstraction (+7179 lines, 41 files, 12 commits) | `22ed38c` | `fc30f42` | 2026-12-11 03:46 |

Decision used: [D-028](../../registers/decisions.md) (research-v1 weights, bands, disqualifier thresholds and the 30-day approval cap, CEO defaults the owner may change). No new decision was needed for this report.

## 3. Reviews
| Subject | Reviewer and record | Verdict | Label |
|---|---|---|---|
| #58 (contract v1.0) | AG-004-08, [code-review.md](../PROMPT-004/code-review.md) "PR #58" | changes requested at `bb278a5`, then merged at `44149fd` | Recovered (the verdict on the final head is not in the file: Inferred that the items were folded in) |
| #61 at `ef33500` | AG-004-08, code-review.md "PROMPT-005: PR #61" | changes requested: AG8-50 (Medium, forgeable decider), AG8-51, AG8-52, AG8-54 (Low) | Recovered |
| #62 at `2e88297` | AG-004-08, code-review.md | approve | Recovered |
| #61 delta to `bd16e24` | AG-004-08, code-review.md "#61 delta ef33500..bd16e24" | **approve**; AG8-50, 51, 52, 54 resolved | Recovered |
| #61 security | AG-004-07; findings S5-M1, S5-M2, L2, L3 are named in #62 and folded into v1.1. Issue #63 records "AG-004-07 no Critical/High/Medium" at merge | no Critical, High or Medium open | Recovered from #62 and [issue #63](https://github.com/nicklasdiener009-debug/autocommerce-ai/issues/63). The review file itself (`reports/PROMPT-005/security-review.md` in the old project files) is **Not recovered** |
| #61 at `7f0c0ef` | Codex independent review, recorded in the #61 PR body | binding, one-shot transaction and rollback, expiry, admin decider and note codes pass | Recovered |
| #65 at `f3f41c0` | Codex independent review ([comment](https://github.com/nicklasdiener009-debug/autocommerce-ai/pull/65#issuecomment-7333562538)) | the two earlier P1 findings (source references, alert evidence in the fingerprint) resolved; all eight checks green | Recovered |
| #65 assumption notes | Codex follow-up ([comment](https://github.com/nicklasdiener009-debug/autocommerce-ai/pull/65#issuecomment-7333583588)) | not a contract blocker; free-text notes are a policy question (F-2) | Recovered |
| #65 at `22ed38c` (final head) | Codex incremental static review ([comment](https://github.com/nicklasdiener009-debug/autocommerce-ai/pull/65#issuecomment-7608943044), 03:39) | **finding F-1 open**, no approval | Recovered |
| #65 security | no security review of the research module is in any durable record | — | Not recovered or never done (unknown) |

Issue #63 records that #65 was merged at 03:46 "with the reviewed change 22ed38c intact" and that F-1 "still needs a follow-up on main" (**Recovered**). So #65 merged seven minutes after a review finding it did not fix, and without a recorded approval of its final head. The D-019 rule asks for review and CEO acceptance before a merge; **Inferred:** the merging session judged F-1 non-blocking, but no record of that acceptance survives.

## 4. Tests run in this session
**Re-verified.** Cloud session, Linux, Node 26.13.1 (checksum-verified tarball from nodejs.org), pnpm 10.28.0, Postgres 16, Redis 7, at `main` `d3b9de36a0170461124cc1150d9ed6ca6a77d1ee`. Commands run from `apps/backend` with `DB_HOST=localhost DB_USERNAME=postgres DB_PASSWORD=<local> REDIS_URL=redis://localhost:6379`.

| Suite | Command | Result |
|---|---|---|
| Unit: research, lifecycle, AI | `TEST_TYPE=unit NODE_OPTIONS=--experimental-vm-modules npx jest --runInBand --forceExit src/lib/research src/modules/lifecycle src/lib/ai src/modules/product-research` | 9 suites, **131 passed**, 0 failed (`score`, `score.property`, `evaluation`, `inputs`, `run`, lifecycle `rules`, `backfill`, `approval-guard`, `ai`) |
| HTTP integration | `TEST_TYPE=integration:http NODE_OPTIONS="--experimental-vm-modules --max-old-space-size=4096" npx jest --runInBand --forceExit integration-tests/http/lifecycle.spec.ts integration-tests/http/research.spec.ts` | 2 suites, **15 passed**, 0 failed, exit 0 |
| F-1 reproduction | a scratch unit test (not committed) using the existing `FakeSource`: candidates A, B, C; the A-B match decided "different" (absent from the partner map, as `medusa.ts` drops `different` and `ignored` matches); A-C and C-B proposed; then `generateCandidates` | `B.duplicate_of = A.id`. **F-1 confirmed** at unit level; not run against the HTTP service |

Not run here: the full backend unit, module and HTTP suites, the browser tests, and lint and typecheck. They ran in CI (section 5). The `product-research` module has no module-level integration test; its storage is covered through the HTTP suite.

## 5. CI
**Recovered** from the check-runs API.
- #61 head `bd16e24`: all 8 checks success (stack, backend-integration, e2e, stripe-gate, docs, tooling-tests, secrets, workflow-lint), [E2E run 46720136236](https://github.com/nicklasdiener009-debug/autocommerce-ai/actions/runs/46720136236).
- #62 head `cc59f16`: 4 docs-workflow checks success (docs only, so the stack workflows did not run).
- #65 head `22ed38c`: all 8 checks success, [E2E run 48707130929](https://github.com/nicklasdiener009-debug/autocommerce-ai/actions/runs/48707130929).
- `main` at `d3b9de3` (today, after PROMPT-006): CI, Stack CI and E2E success ([CI run 48816932178](https://github.com/nicklasdiener009-debug/autocommerce-ai/actions/runs/48816932178)).

## 6. Contract coverage (sections 5 and 6)
**Recovered** from the PR bodies and checked against the code on `main` in this session where marked.

| Contract item | State |
|---|---|
| 5.1 `recordTransition` gates (409 `gate_not_met`), `currentState`, advisory lock per link | Built; covered by `rules.unit.spec.ts` (property tests) and `lifecycle.spec.ts` |
| 5.1 approvals: user-only decisions (API key 403), real admin user, binding to subject and store, one-shot consumption, 30-day cap, fixed note codes | Built; reviewed (section 3); guard test `approval-guard.unit.spec.ts` |
| 5.1 back-fill CLI, idempotent | Built; covered by `backfill.unit.spec.ts` and the HTTP suite |
| 5.2 candidate generation, `duplicate_of` never merged | Built; **F-1** open |
| 5.2 `research-v1` components, weights, unknowns not redistributed, confidence bands | Built; `score`, `score.property` and `evaluation` unit tests |
| 5.2 VAT basis of the margin (`vat_basis_mismatch`, no VAT rate applied) | Built; covered by unit tests named in #65 |
| 5.2 safety, legal and IP always "not checked", caps confidence at `medium` | Built (#65 body) |
| 5.2 disqualifiers and 4 → 3 → 4 on trigger changes | Built; alert evidence in the fingerprint reviewed at `f3f41c0` |
| 5.2 reports with evidence classes | Built |
| 6 AI abstraction disabled, budget guard, customer-field guard | Built and unit-tested. **Re-verified:** `grep` finds no import of `src/lib/ai` outside that folder, so the "fails startup" check for a bad `AI_PROVIDER` never runs in the app today; it runs only when a later stage wires the provider |
| 9 "one lifecycle test per stage that extends the previous stage's fixtures" | `research.spec.ts` runs on `sup-<id>` supplier products with the real lifecycle module and back-fill (#65); PROMPT-006 extended it to state 5 |

The programme's master checklist rows for PROMPT-005 lived in the old checklist artifact and are **Not recovered**, so this report cannot list row-by-row statuses. The restored checklist is maintained by the restoration programme.

## 7. Open findings
| # | Finding | Severity | State |
|---|---|---|---|
| F-1 | Duplicate grouping ignores an explicit "different" decision when the two candidates are still connected through a third candidate. `syncDuplicates` (`src/lib/research/run.ts`) builds groups from proposed and confirmed matches only, so B can be marked a duplicate of A through C and drops out of ranking even though an operator decided A and B differ. | Medium (**Inferred** severity: a candidate is wrongly excluded from research ranking; no price, publication or customer effect) | Open on `main`. Needs a precedence rule (does "different" split the group?) and a three-candidate regression test, then a review. A follow-up task, not part of this docs PR |
| F-2 | Research assumption notes accept free text up to 500 characters and store it verbatim. The contract (5.2) does not forbid personal data there; approval notes (5.1) use fixed codes. | Low | Open policy question. Operators should keep personal data out of notes. Either record the operator policy or switch to fixed reason codes |
| F-3 | No security review of the research module is on record. | Low (**Inferred**) | The admin routes reuse the reviewed lifecycle and limiter patterns; a short security pass over `/admin/ac/research/**` and the assumption route is recommended |
| F-4 | In-process code with container access could still call `decideApproval` with a real user ID. | Residual, documented in the contract | Accepted in v1.1 |

## 8. Risks, exceptions and rollback
- **Exceptions to the stage gate** (programme baseline: master checklist verified, independent code and security review with no open Critical or High, CI green on `main`, stage report written): no Critical or High finding is open and CI is green, but F-1 is an open Medium on #65, the research module has no security review on record, and the checklist rows are not recovered.
- **No live data.** Research has only run on fixture suppliers in tests. **Inferred:** the PROMPT-004 report says no live supplier is connected, and no record shows a research run on real data.
- **Rollback:** revert the merge commits `fc30f42` and `e9a08a6`. The down migrations drop the research and lifecycle tables, so export stored records first; PROMPT-006 validation depends on both modules.

## 9. Next steps
1. Fix F-1 on its own branch: decide the precedence rule, add the three-candidate unit and HTTP regression, get an independent review.
2. Decide F-2 (operator policy or fixed codes) and record it.
3. Run a short security review of the research admin routes (F-3).
4. Restoration programme: set the PROMPT-005 checklist rows from this report.

## Change log
- 2026-12-11 CEO (stage report thread, new account): first version, reconstructed from PRs #58, #61, #62, #65, issue #63 and `code-review.md`, with the research and lifecycle tests re-run at `d3b9de3`.
