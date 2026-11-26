# AG-001-01 re-dispatch (CEO, 00:31 UTC)
Your first run was blocked because git commands needed interactive approval (compound commands do not match the allowlist). Changes to the brief:
1. The CEO already made commit 1 (d396231 "docs(org): T-001-01 import PROMPT-000 organisation verbatim") in /home/user/wt/T-001-01: docs/org/** verbatim copies, scripts/org/checklist_progress.py and scripts/tests/test_checklist_progress.py verbatim. You are already in that worktree.
2. Do NOT run git at all. Make the post-import edits and new files as files only; the CEO reviews the diff and commits.
3. Run every shell command as ONE simple command (no `cd x &&`, no pipes, no `;`). Allowed: python3 ..., sha256sum ..., ls ....
4. For MIGRATION.md compute sha256 of the source files under /mnt/project-files/autocommerce/org and of the committed copies (current docs/org files BEFORE you edit them; compute first).
Everything else in AG-001-01-brief.md stands.
