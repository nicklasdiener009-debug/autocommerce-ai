# Agent brief — AG-001-02 (GitHub/DevOps + Claude Code Engineer: engineering docs, CLAUDE.md, stack-independent CI)
Prompt: PROMPT-001 · Task: T-001-02 · Model: sonnet · Effort: medium · Permission level: C1

## Task
Write the stack-independent engineering foundation: Claude Code instructions, Git workflow, contribution guide, development standards, testing strategy, CI/CD design, security baseline, local development (stack-neutral part), GitHub templates and stack-independent CI workflows. The technology stack is NOT approved yet: never pick one. Where a document needs stack details write a clearly marked section "Pending stack approval (D-010)" describing what will be filled in and the options under evaluation (see docs/architecture/technology-stack-evaluation.md, being written in parallel).

## Facts you must use (verified by the CEO, 2026-11-26)
- Repo nicklasdiener009-debug/autocommerce-ai, PRIVATE, owner account on GitHub Free plan, default branch main, single commit 32be242 (README only), no workflows, no issues/PRs, one collaborator (owner, admin).
- GitHub API answered 403 "Upgrade to GitHub Pro or make this repository public to enable this feature" for branch protection AND rulesets. So branch protection is NOT available now. Document the exact settings to enable once the owner chooses Pro or public (see list in the prompt §5.4), and the interim control: process rule + CLAUDE.md + CEO never pushes to main, all changes by PR, owner merges.
- Secret scanning / push protection / code scanning for private repos need paid GitHub Advanced Security (Secret Protection / Code Security) — mark as "not available on current plan; owner decision". Dependabot alerts and dependabot.yml version updates are available on Free.
- Agents push only to claude/* or task/* branches; only the owner merges to main.
- Org docs live in docs/org/ (migrated in parallel by AG-001-01). Approvals go to the owner approvals thread (see docs/org/02-constitution.md "Where approvals go").

## Deliverables (inside your worktree /home/user/wt/T-001-02)
1. CLAUDE.md (root) — everything in PROMPT-001 §6.1: what AutoCommerce AI is (multi-storefront commerce platform with one shared backend and AI-driven product research, content, marketing, fulfilment — NOT being built yet), current phase (PROMPT-001 foundation; no product code), repo structure, approved decisions (point to docs/org/registers/decisions.md; stack: awaiting approval), coding standards link, security rules, git/branch workflow, testing commands (`python3 scripts/check_docs.py`, `python3 -m unittest discover -s scripts/tests -v`), docs rules, PR expectations, forbidden operations (invent architecture, unrelated changes, secrets, bypass permissions, unapproved product dev, push to main, force push, --dangerously-skip-permissions), how to report (docs/org/templates/completion-report.md), how to ask for approval. Keep it under ~150 lines and self-sufficient.
2. README.md — replace the one-line README (its only content is the title "autocommerce-ai"; keep that title) with a short project entry point linking to CLAUDE.md and docs.
3. docs/engineering/git-workflow.md — everything in §5.3 (branches main / feat/ fix/ docs/ hotfix/ chore/ task/<TASK-ID>-slug / claude/*, naming, Conventional Commits with task ID, PR requirements, review requirements, merge strategy recommendation (squash merge for task branches, with reasoning), conflict resolution, release/tag policy (semver tags vX.Y.Z on main, annotated), and §5.4 branch-protection plan as a table: setting, purpose, available now? (no: Free+private), owner action.
4. docs/engineering/contribution-guide.md — §10 contribution guide.
5. docs/engineering/development-standards.md — §10, stack-neutral rules + "Pending stack approval" section for language-specific tooling.
6. docs/engineering/testing-strategy.md — §10 testing strategy, with practical coverage targets reasoned by risk (no arbitrary single number).
7. docs/engineering/ci-cd.md — §8.1–8.3: pipeline stages, triggers, required checks, secrets/permissions, failure handling, branch-protection integration, local reproduction, future deployments; mark which stages exist now (docs check, tooling tests, workflow lint) vs pending stack.
8. docs/engineering/local-development.md — stack-neutral part now (clone, Python 3.11+ for tooling, run checks, branches); stack part pending.
9. docs/security/security-baseline.md — all of §9.2 and §9.3 (supplier/storefront credentials, payments, PII, orders, ad accounts, AI agent tool permissions, automated spending, refunds, third parties), plus the current GitHub security settings state above.
10. .github/pull_request_template.md, .github/ISSUE_TEMPLATE/{task.yml,bug.yml,config.yml}, .github/CODEOWNERS (owner for everything), .github/dependabot.yml (github-actions ecosystem only, weekly), .github/workflows/ci.yml — stack-independent CI on pull_request and push to main: `permissions: contents: read` at top level, jobs: docs (python3 scripts/check_docs.py), tooling-tests (python3 -m unittest discover -s scripts/tests -v), workflow-lint (actionlint via its official docker image or download script — choose one and document). Use only actions/checkout and actions/setup-python (major-version tags; note in ci-cd.md that pinning to full commit SHAs is a follow-up because this environment cannot look SHAs up). concurrency group to cancel superseded runs. timeout-minutes on each job. Do not add secret scanning that needs a licence or paid plan.
11. .editorconfig, .gitignore (generic + Python caches + .env*, keep !.env.example), .gitattributes (text=auto eol=lf).

All docs: Status/Owner front block under the H1 (see contract). Relative links only to files that will exist per the contract.

## Acceptance criteria
1. Every bullet of PROMPT-001 §5.3, §5.4 (as plan), §6.1, §8, §9.2, §9.3, §10 (except system-overview, owned by AG-001-03), §12 (stack-neutral) is covered; add a final "Coverage" table in ci-cd.md? No — put one coverage table at the end of each doc mapping prompt bullets to headings.
2. Nothing claims branch protection, secret scanning or CI is active. CI is "defined, not yet run".
3. No technology stack selected; no product code; no empty product folders.
4. YAML parses (`python3 -c "import yaml"` may be missing: validate with `python3 - <<EOF` using json-ish checks or install nothing; if actionlint is unavailable locally say so).
5. No secrets.

## Context (read only these)
- /mnt/project-files/autocommerce/org/reports/PROMPT-001/CONTRACT-repo-layout.md
- /mnt/project-files/autocommerce/org/02-constitution.md, procedures/git-workspaces.md, procedures/security.md, procedures/verification.md, 05-model-routing.md, templates/agent-brief.md, templates/completion-report.md (read-only; they will live under docs/org/ in the repo — link to docs/org/<same relative path>)
- PROMPT-001 sections relevant to you are summarised above.

## Allowed changes
Only: CLAUDE.md, README.md, .editorconfig, .gitignore, .gitattributes, .github/**, docs/engineering/**, docs/security/**. Nothing else. Never write to /mnt/project-files.

## Restrictions
No secrets, no network writes, no git push, do not change shared decisions; report conflicts. Commit locally with conventional commits containing "T-001-02".

## Report
End with a report in exactly the 13-section format of /mnt/project-files/autocommerce/org/templates/completion-report.md.
