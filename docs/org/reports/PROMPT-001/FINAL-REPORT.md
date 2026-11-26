# PROMPT-001 final report: Project Foundation

Status: final (merged to main 2026-11-26; see Addendum)
Owner: CEO (CEO-001)

Date: 2026-11-26. The primary execution record is the [PROMPT-001 checklist](https://claude.ai/artifact/8z6q15svS8KnCnmritPxhE). This report links to it and does not replace it. Repository state is branch `claude/project-thread-lpughg`, PR #1 to `main` (draft, unmerged). Every claim below was observed by the CEO unless it is marked as agent-reported or GUESS.

## Addendum: state after the report (2026-11-26, 12:31 UTC)

Sections A, D, J, M and N describe the state at 01:11 UTC. The following happened afterwards:

- **PR #1 merged.** The CEO merged it at 01:15 UTC as `50e1fd1`, after the owner wrote "i allow you to merge" in the approvals thread. R-133 is VERIFIED, so the checklist now has 74 of 79 rows verified.
- **D-018 (B-002):** the old project-folder org copy stays a read-only archive. It is deleted when PROMPT-002 starts, and the owner has already approved that deletion. Merged in PR #6.
- **D-019:** standing owner permission for the CEO to merge PRs. The conditions are: merge commit only, CI green on the PR head, review and CEO acceptance done, never merge past a failing check, and report each merge to the owner. It amends D-011 and was merged in PR #6.
- **A-005 and A-008 done:** GitHub Actions are pinned to commit SHAs and pnpm/action-setup is on v6 (PR #7). Dependabot bumps #2, #3 and #4 were also merged. This closes security finding M-1.
- **UPDATE STATUS redesigned at the owner's request (PR #8).** One press now sends the request to Claude through an artifact comment. The owner's first press at 01:27 UTC reached the CEO session within 5 s and became reconciliation rec-5, with no status changes.
- **B-003 done (12:36 UTC, done in the owner's browser at the owner's request by the organisation thread):** auto-delete head branches and Dependabot alerts were already on, and Dependabot security updates were switched on at the owner's request. The CEO cannot read repo settings from this session (R-008), so this is reported, not CEO-verified.
- **Still open:** R-081 (running services not reproduced by the CEO) and risk R-014 (Arm runtime untested).


## A. Executive summary

The repository went from a one-line README to a working engineering foundation:

- the migrated organisation (`docs/org/`);
- a Git workflow and process-based protection of `main`;
- a root `CLAUDE.md`;
- the engineering, security and architecture documents;
- an approved free stack (Medusa v2 + Next.js monorepo, D-010) with a running skeleton;
- two CI workflows that are green and were shown to go red on a deliberate failure.

No product functionality was built.

**Readiness: READY WITH DISCLOSED EXCEPTIONS.** The main exception is that the owner has not yet reviewed and merged PR #1. Section M lists the others.

## B. Repository audit

- **Initial state** (audit [06-project-foundation-audit.md](../../06-project-foundation-audit.md), 00:17–00:22 UTC):
  - private repo, default branch `main`;
  - 1 commit (`32be242`), `README.md` only;
  - no workflows, issues or PRs;
  - branch protection and rulesets unavailable (HTTP 403 on GitHub Free + private).
- **Final state:** `main` is unchanged at `32be242`. All work is on `claude/project-thread-lpughg`, which was 36 commits ahead when this report was committed, with PR #1 open. The tracked top-level paths are documented in [repository-structure.md](../../../architecture/repository-structure.md):
  - `.claude/`, `.github/`, `apps/` and `docs/`;
  - `scripts/` and `README.md`;
  - `CLAUDE.md`, `SECURITY.md` and the monorepo files.

## C. Implementation summary

| Area | Deliverable | Task |
|---|---|---|
| Org migration | Verbatim copy commit `d396231`, then path fixes. [MIGRATION.md](../../MIGRATION.md) has the sha256 table (32/32 verified by the CEO). The project-folder copy is frozen (D-012). | T-001-01 |
| Docs validation | `scripts/check_docs.py` and its manifest, 58 tests | T-001-01 |
| Git workflow | [git-workflow.md](../../../engineering/git-workflow.md), [contribution-guide.md](../../../engineering/contribution-guide.md) | T-001-02 |
| Claude Code | Root `CLAUDE.md` (updated for the approved stack). `.claude/settings.json` deny rules block pushes to main, force pushes, and reads of `.env` and key files. | T-001-02, CEO |
| Standards | [development-standards.md](../../../engineering/development-standards.md), [testing-strategy.md](../../../engineering/testing-strategy.md) | T-001-02, T-001-07 |
| Security | [security-baseline.md](../../../security/security-baseline.md), `SECURITY.md`, gitleaks CI job | T-001-02, T-001-04 |
| Architecture | [technology-stack-evaluation.md](../../../architecture/technology-stack-evaluation.md), [initial-system-blueprint.md](../../../architecture/initial-system-blueprint.md), [system-overview.md](../../../architecture/system-overview.md), ADR-0001/0002, [verification-spike.md](../../../architecture/verification-spike.md) | T-001-03, T-001-08 |
| Stack skeleton | pnpm 10.28.0 + Turborepo, Node 26.13.1. `apps/backend` is Medusa 2.23.0 and `apps/storefront` is Next.js 16.4.6. Also docker-compose (Postgres 17, Redis 7) and `.env.example` placeholders. | T-001-07 |
| Dev environment | [local-development.md](../../../engineering/local-development.md) | T-001-02, T-001-07 |
| CI | `.github/workflows/ci.yml` (docs, tooling-tests, workflow-lint, secrets) and `stack-ci.yml` (format, lint, typecheck, test, build). See [ci-cd.md](../../../engineering/ci-cd.md). | T-001-02, T-001-07 |
| Templates | The agent brief and completion report were extended (§6.4). | CEO |

## D. GitHub configuration

- **Branch protection and rulesets:** not available on Free + private (HTTP 403). The owner chose to stay on Free, private, with a process rule (D-011): only the owner merges, and agents never push to `main`.
  - This is enforced by `CLAUDE.md`, the `.claude/settings.json` deny rules, CODEOWNERS and the git-workflow docs.
  - It is **not** technically enforced (R-006).
- **Required checks:** cannot be enforced (same plan limit). The owner should merge only with green CI.
- **Permissions:** both workflows use `permissions: contents: read` and `persist-credentials: false`. Docker images are pinned by digest. Actions are still pinned by tag (M-1, A-005).
- **PRs:** PR #1 is the integration PR. CI ran on every push. It is a draft and must not be merged without owner review.
- **Settings the CEO cannot change** (R-008, the proxy blocks the settings API): auto-delete head branches, Dependabot alerts and Dependabot security updates. These are owner actions (B-003, free). Dependabot version updates are configured in `.github/dependabot.yml` for github-actions and npm.

## E. Technology stack

- **Evaluation:** the evaluation covered 20 decision areas, each with at least 3 alternatives. It used 15 weighted criteria and cited 24 sources.
- **Recommendation and decision:** one coherent free stack, approved by the owner at 00:35:36 UTC (D-010):
  - a TypeScript monorepo, with Medusa v2 as a modular monolith (D-013) and one Next.js storefront app;
  - self-hosted Postgres and Redis;
  - Cloudflare free (R2) and Stripe;
  - Claude behind an AI gate.
- **Delegated follow-up choices** (D-014): AI budget $0 until first revenue, NL + DE in EUR, the first store on a free Oracle VM.
- **Spike decisions:** the verification spike changed one D-014 point. Guest checkout comes first (D-016), because Medusa allows one account per email across stores. The licence-key rule is D-017.
- **Implementation:** the skeleton is built and green in CI.

## F. Architecture

- **Approved:**
  - the stack (D-010);
  - a modular monolith on Medusa v2 (D-013), with module boundaries per the blueprint;
  - guest checkout first (D-016).
- **Still proposed:** blueprint component details (15 components), event flows, storefront isolation, scaling and security boundaries. The blueprint's Status line remains `proposed`.

## G. Claude Code and agent activity

Source: [agents.md](../../registers/agents.md).

| Agent | Role | Mechanism / model | Outcome |
|---|---|---|---|
| CEO-001 | Coordination, integration, acceptance | Project thread, claude-opus-5-5 | This report |
| AG-001-01 | Org migration + docs validator | Claude Code CLI, sonnet, worktree | Accepted after 1 re-dispatch + 1 revision |
| AG-001-02 | Eng docs, CLAUDE.md, CI | Claude Code CLI, sonnet, worktree | Accepted after reviews |
| AG-001-03 | Stack evaluation, blueprint | Project thread | Owner approved D-010/D-013 |
| AG-001-04 | Independent security review | Project thread | 0 critical, 0 high, 3 medium, 9 low |
| AG-001-05 | Independent reviewer | Subagent, opus | 17 findings, all fixed or recorded |
| AG-001-06 | Claude Code workflow validation | Claude Code CLI, haiku, worktree | 8/8 steps evidenced |
| AG-001-07 | Stack skeleton + dev env | Project thread (same as AG-001-03) | Built and CI-verified |
| AG-001-08 | Verification spike | Project thread | 6 PASS, 4 partly BLOCKED, 1 FAIL, leading to D-016/D-017 |

How the CLI agents worked:

- CLI agents ran with `--allowedTools` lists only. `--dangerously-skip-permissions` was never used.
- Headless permission prompts blocked compound git commands (R-010), so the CEO made the commits for those agents.
- The parallel threads followed D-015.

## H. CI/CD and testing

| Evidence | Result |
|---|---|
| CI run 45729196795 (00:30) | docs job red for a real reason (missing docs), then fixed |
| CI runs 2–9 | green |
| Stack CI run 45732706784 (d0533e3) | green, about 2 min |
| Deliberate failure `a57dd0e` | Stack CI run 45733290890 **red** (storefront#test). CI run 45733290721 **red** (docs, broken link). Reverted in `5a3bf1a`. |
| CEO acceptance [accept_foundation.py](ceo-acceptance/accept_foundation.py) | 48/48 PASS. One false positive (the secret scan matched its own pattern) was fixed. |
| CEO fresh clone ([fresh-clone-check.md](ceo-acceptance/fresh-clone-check.md)) | `pnpm install --frozen-lockfile` + `pnpm check` exit 0 on Node 26.13.1 |
| Local `check_docs.py` / unittest | exit 0 / 58 OK |
| Not run by the CEO | `docker compose up` and the running-app checks. There is no Docker daemon in the CEO sandbox, so these are agent-reported only (AG-001-07). |

## I. Security

- **Controls:**
  - the gitleaks job scans full history and found no leaks;
  - `.gitignore` covers env and key files;
  - deny rules in `.claude/settings.json`;
  - least-privilege workflow tokens;
  - Docker images pinned by digest;
  - `.env.example` files hold placeholders only;
  - no credentials or production accounts were created.
- **Review AG-001-04:** no critical or high findings.
  - Fixed: M-2, M-3, L-1..L-4, L-6, L-7, L-9.
  - Open:
    - M-1, pin actions by SHA (A-005);
    - L-8, owner settings (B-003);
    - L-5, identifiers if the repo ever goes public.
- **Residual risks:** see [risks.md](../../registers/risks.md).
  - R-006: main is not technically protected.
  - R-012: Medusa Enterprise packages.
  - R-013: one account per email.
  - R-014: Arm runtime untested.

## J. Checklist

Final totals after reconciliation rec-4 (79 rows):

| Status | Rows |
|---|---|
| VERIFIED | 73 |
| COMPLETED | 2: R-014 (old copy retirement, owner), R-081 (services step not reproduced by the CEO) |
| NOT APPLICABLE | 3: R-018, R-020, R-044, all need branch protection, which is unavailable (D-011) |
| Awaiting owner | R-133 (owner review and merge of PR #1), R-014 |
| BLOCKED | 0 |

Each row holds its evidence and history in the checklist.

## K. Corrections and improvements

- **Defects fixed:**
  - AG-001-01 run 1 was blocked by permission prompts and was re-dispatched.
  - Review F-01..F-17 were fixed or recorded (C-005, C-006).
  - Security findings were fixed as listed in I.
  - The Node 20 action deprecation was fixed by upgrading to checkout@v5 and setup-python@v6.
  - Two timestamps had been written ahead of the clock and were corrected (A-007).
  - The acceptance script's false positive was fixed.
  - Stale "stack pending" wording was removed from CLAUDE.md, the README, the blueprint, the security baseline and the standards.
- **Improvements done:** A-004 (gitleaks), A-006 (UPDATE STATUS queue-first, plus the artifact-comment wake path), A-007, C-002 (verbatim [PROMPT-001](../../prompts/PROMPT-001.md)).
- **Deferred:** A-005, A-008 (pnpm/action-setup Node 24), B-002, B-003, C-004..C-006. See [improvements.md](../../registers/improvements.md).

## L. Resource usage

| Item | Value |
|---|---|
| CLI-reported cost | AG-001-01 $1.39 (3 runs), AG-001-02 $0.57, AG-001-06 $0.011: about $1.97 total |
| Subagent AG-001-05 | 127,013 tokens, 251 s, cost n/a |
| Threads (CEO, AG-001-03/04/07/08) | n/a (not reported) |
| GitHub Actions | about 15 s per CI run, about 2 min per Stack CI run, on the free quota |
| Money spent | $0 |

## M. Outstanding issues

| Issue | Impact | Action required |
|---|---|---|
| PR #1 not reviewed or merged (R-133) | Foundation not on `main` yet | Owner reviews and merges PR #1 with green CI |
| No technical branch protection (R-006, D-011) | A mistaken push or merge is possible | Process rule. Revisit if the plan or visibility changes. |
| Actions pinned by tag, not SHA (M-1, A-005) | Supply-chain hardening gap (medium) | Pin to SHAs in a later PR; Dependabot keeps them current |
| Free repo settings off (L-8, B-003) | No Dependabot security alerts | Owner turns on auto-delete head branches, Dependabot alerts and Dependabot security updates |
| Old project-folder org copy (B-002, R-014) | Two copies exist; the repo copy is authoritative after merge | Owner decides to archive or delete it after the merge |
| Services start not reproduced by the CEO (R-081) | Low; agent-reported, and CI builds pass | Re-check on first product work with Docker available |
| Arm runtime untested (R-014 risk, V-4) | First free Oracle VM is Arm | Test before the first deployment prompt |

## N. Owner decisions

- **Made:**
  - D-010, stack;
  - D-011, Free + private with a process rule;
  - D-013, modular monolith;
  - D-014, delegated details;
  - D-015, parallel threads;
  - D-016, guest checkout first;
  - D-017, no Medusa licence key or Enterprise features.
- **Pending:** PR #1 merge, B-002 (retire the old copy) and B-003 (free settings).
- **Recommendation:** merge PR #1 once it is reviewed, turn on the B-003 settings, and keep the old copy as a read-only archive until PROMPT-002 starts.

## O. Next-prompt readiness

**READY WITH DISCLOSED EXCEPTIONS.** Every gate item in §20 is met or has a documented owner action:

- audit;
- migration;
- structure;
- workflow (branch protection replaced by D-011);
- Claude Code validation;
- evaluation;
- stack decision;
- skeleton;
- CI tested green and red;
- security reviewed, with no critical or high findings;
- standards;
- blueprint;
- reproducible environment;
- checklist reconciled;
- independent review;
- this report.

The disclosed exceptions are the items in M. None is a blocker, except that PROMPT-002 should start from `main` after the owner merges PR #1.

## P. Recommended next step

PROMPT-002 should build the first product slice on the skeleton:

- one storefront for NL + DE in EUR, with catalogue browsing and a guest checkout through Stripe-hosted Checkout in test mode;
- integration and E2E tests;
- Arm verification;
- a staging-only deployment design for the free Oracle VM.

Before it begins:

1. The owner merges PR #1.
2. The owner enables the B-003 settings.
3. A-005 (SHA pinning) is done in the first PR of PROMPT-002.

## Deviations from the §22 sequence

- The stack evaluation started in Phase 1, in its own thread in parallel, to save time. No stack code was written before owner approval.
- Following D-015, work was split into parallel threads: stack, security, verification spike and skeleton.
- A verification spike (T-001-08) was added before the skeleton to test the approved stack's assumptions. It caught V-11, which led to D-016.
- UPDATE STATUS from the owner's view failed through the scheduled task ("resource not found"). The artifact-comment path was verified instead (00:43 UTC).
