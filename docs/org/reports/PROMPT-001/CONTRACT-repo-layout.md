# PROMPT-001 shared contract — repository layout and interfaces (CEO, 2026-11-26)
All PROMPT-001 agents follow this. Changes only by the CEO.

## Stack-independent layout (created in PROMPT-001 before stack approval)
```
README.md                 project entry point (owned by AG-001-02)
CLAUDE.md                 Claude Code instructions (AG-001-02)
.editorconfig .gitignore .gitattributes   (AG-001-02)
.github/                  PR template, issue templates, CODEOWNERS, dependabot.yml, workflows/ (AG-001-02)
docs/org/                 migrated PROMPT-000 organisation (AG-001-01); 06-project-foundation-audit.md and reports/PROMPT-001/ owned by CEO
docs/architecture/        stack evaluation, blueprint, system overview, repository structure, ADRs (AG-001-03)
docs/engineering/         git workflow, contribution guide, standards, testing strategy, ci-cd, local development (AG-001-02)
docs/security/            security-baseline.md (AG-001-02)
scripts/                  repo tooling, Python 3 stdlib only (AG-001-01): scripts/check_docs.py, scripts/org/checklist_progress.py, tests under scripts/tests/
```
NO empty product directories (apps/, services/, packages/, infrastructure/, integrations/) are created until the owner approves the stack. They are described as PROPOSED in docs/architecture/repository-structure.md.

## Interfaces
- `python3 scripts/check_docs.py` — exit 0 when docs are valid, 1 with one line per problem `path:line: message` otherwise. Checks: broken relative Markdown links (files and #anchors), required documents present (list in scripts/docs_manifest.json), duplicate authoritative docs (two files claiming `Status: authoritative` for the same `Topic:`), required sections per document (manifest). CI runs exactly this command.
- `python3 -m unittest discover -s scripts/tests -v` — the repo tooling test suite. CI runs exactly this command.
- Python version for tooling: 3.11+ stdlib only, no pip installs.
- Every Markdown doc under docs/ that is a governing document starts with a short front block:
  `Status: authoritative | proposed | awaiting owner approval | superseded` and `Owner: <role>` lines directly under the H1.

## Branches
Each agent works only in its worktree /home/user/wt/<TASK-ID> on branch task/<TASK-ID>-<slug>, commits locally with conventional commits containing the task ID, never pushes. CEO integrates into claude/project-thread-lpughg and opens the PR.
