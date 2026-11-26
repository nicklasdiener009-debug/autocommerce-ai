# Agent brief — AG-001-01 (Claude Code Engineer: organisation migration + docs validation)
Prompt: PROMPT-001 · Task: T-001-01 · Model: sonnet · Effort: medium · Permission level: C1

## Task
Migrate the approved PROMPT-000 organisation documentation from /mnt/project-files/autocommerce/org/ (read-only source) into the repository at docs/org/, preserving content, and build the lightweight documentation validator used by CI.

## Deliverables (exact paths, inside your worktree /home/user/wt/T-001-01)
1. docs/org/ — copies of: README.md, 01-environment-audit.md, 02-constitution.md, 03-organisation.md, 04-agent-lifecycle.md, 05-model-routing.md, procedures/*.md, templates/* , registers/*.md, prompts/PROMPT-000.md, reports/PROMPT-000/*.md and *.txt (NOT the *.json CLI outputs, NOT checklist/ html or seed json, NOT __pycache__, NOT org-demo.bundle).
2. Content rule: copy byte-for-byte first and commit that as commit 1 ("docs(org): T-001-01 import PROMPT-000 organisation verbatim") so the history shows the original. Then, in later commits, only make these edits: (a) fix paths that pointed at /mnt/project-files/autocommerce/org/... to repo-relative links; (b) add the front block lines `Status:` / `Owner:` under the H1 (Status: authoritative for constitution, organisation, lifecycle, routing, procedures, registers; templates: authoritative; reports: record); (c) add one Change log line to every changed file: "- 2026-11-26 Migrated into repository docs/org (PROMPT-001, T-001-01); paths updated; no rule changed." Never change a rule's meaning. If a rule is now factually stale (e.g. git-workspaces.md says "no remote repository"), do NOT rewrite it: list it in docs/org/MIGRATION.md under "Stale statements needing CEO/owner decision".
3. docs/org/MIGRATION.md — table: source path, repo path, sha256 of source, sha256 of repo copy after commit 1 (must match), edits made after commit 1, whether policy affected (expect "no"). Plus the stale-statements list and a note that /mnt/project-files/autocommerce/org remains in place until the owner approves its retirement.
4. scripts/org/checklist_progress.py and scripts/tests/test_checklist_progress.py — moved from source tools/ (copy verbatim, adjust only import paths so tests pass from repo root).
5. scripts/check_docs.py + scripts/docs_manifest.json + scripts/tests/test_check_docs.py implementing exactly the interface in /mnt/project-files/autocommerce/org/reports/PROMPT-001/CONTRACT-repo-layout.md. The manifest must list the required documents of PROMPT-001 (all files named in the contract and: docs/org/06-project-foundation-audit.md, docs/architecture/technology-stack-evaluation.md, docs/architecture/initial-system-blueprint.md, docs/architecture/system-overview.md, docs/architecture/repository-structure.md, docs/engineering/{git-workflow,contribution-guide,development-standards,testing-strategy,ci-cd,local-development}.md, docs/security/security-baseline.md, CLAUDE.md, README.md). Other agents write those files in parallel; the validator must report them as missing in your worktree, that is expected. Support a `--only-existing` flag that skips the "required document missing" check (for use inside a single worktree), but CI uses no flag. Link check: ignore http(s)/mailto links, code spans and fenced code blocks; resolve relative to the file; check heading anchors with GitHub slug rules. Tests must cover each check with a passing and failing fixture (use tempfile dirs, not the real repo).

## Acceptance criteria
1. Commit 1 copies are identical to source (sha256 in MIGRATION.md matches `sha256sum` of source).
2. `python3 scripts/check_docs.py --only-existing` exits 0 in your worktree.
3. `python3 -m unittest discover -s scripts/tests -v` passes; at least 1 failing-fixture test per check type.
4. No rule meaning changed; every post-import edit listed in MIGRATION.md.
5. No secrets, no files outside the allowed paths.

## Context (read only these)
- /mnt/project-files/autocommerce/org/ (source, READ ONLY)
- /mnt/project-files/autocommerce/org/reports/PROMPT-001/CONTRACT-repo-layout.md

## Allowed changes
Only docs/org/** (except docs/org/06-project-foundation-audit.md and docs/org/reports/PROMPT-001/**) and scripts/**. Nothing else. Never write to /mnt/project-files.

## Restrictions
No secrets, no network, no git push, no deletions outside your paths, do not change shared decisions; report conflicts instead. Commit locally on your branch with conventional commits including "T-001-01".

## Report
End with a report in exactly the 13-section format of /mnt/project-files/autocommerce/org/templates/completion-report.md.
