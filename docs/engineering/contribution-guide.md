# Contribution guide

Status: proposed
Owner: GitHub/DevOps (AG-001-02)

For humans and AI agents contributing to this repository. Read [CLAUDE.md](../../CLAUDE.md) first.

## Before you start
1. Have a task: an ID (e.g. `T-001-02`), a brief or issue ([task template](../../.github/ISSUE_TEMPLATE/task.yml)), acceptance criteria and **allowed paths**.
2. Check the stack status. Until decision D-010 is approved, contribute documents, process and stack-independent tooling only.
3. Check whether the work needs owner approval (stack, spending, deploys, auth, data deletion, external messages). If so, ask via the approvals thread ([constitution](../org/02-constitution.md)) and continue with what does not depend on it.

## Workflow
1. Create a worktree and branch: `git worktree add ../wt/<TASK-ID> -b task/<TASK-ID>-<slug>` ([git workflow](git-workflow.md)).
2. Change only the allowed paths. Do not fix unrelated things; note them in the report.
3. Follow [development standards](development-standards.md) and the [testing strategy](testing-strategy.md).
4. Run the checks ([local development](local-development.md)):
   ```
   python3 scripts/check_docs.py
   python3 -m unittest discover -s scripts/tests -v
   ```
5. Commit with Conventional Commits and the task ID. Do not push to `main`.
6. Open a PR with the [template](../../.github/pull_request_template.md) (or hand the branch to the CEO, who opens it). After review, the owner or the CEO merges, under the D-019 conditions in [git-workflow.md](git-workflow.md).
7. Address review comments with new commits; re-run checks.
8. Report using [completion-report.md](../org/templates/completion-report.md).

## What a good contribution looks like
- Small and focused; one task, one PR.
- Evidence in the PR: exact commands and result tails; honest about what was not run.
- Docs updated in the same PR when behaviour, process or decisions change. Decisions go to the [decisions register](../org/registers/decisions.md), not into prose elsewhere.
- Guesses labelled GUESS; no claims of active protections, checks or tests that did not run.

## Reporting bugs and requesting changes
Use the [bug template](../../.github/ISSUE_TEMPLATE/bug.yml) or [task template](../../.github/ISSUE_TEMPLATE/task.yml). Never paste secrets, customer data or personal data into issues, PRs or logs. Security problems: do not open a public issue; tell the owner directly (see [security baseline](../security/security-baseline.md#incident-response)).

## Do not
Invent architecture; pick a technology; commit secrets; bypass permissions or use `--dangerously-skip-permissions`; force push; push to `main`; change another task's files; start product development before approval.

## Coverage
| Requirement | Heading |
|---|---|
| Onboarding / prerequisites | Before you start |
| Contribution process | Workflow |
| Quality expectations | What a good contribution looks like |
| Issue and bug reporting | Reporting bugs and requesting changes |
| Prohibited actions | Do not |
- 2026-11-26 CEO: merge step updated for D-019.
