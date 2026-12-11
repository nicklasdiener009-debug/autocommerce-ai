## Summary
<!-- What changes and why, in 1-3 sentences. -->

## Task / prompt
<!-- Task ID (e.g. T-001-02), prompt ID, link to the brief or issue. -->

## Type
- [ ] docs
- [ ] feat
- [ ] fix
- [ ] chore
- [ ] test
- [ ] ci

## Checklist
- [ ] Branch is `task/<TASK-ID>-slug`, `claude/*` or a type-prefixed branch; not `main`
- [ ] Only files within the task's allowed paths changed (no unrelated changes)
- [ ] `python3 scripts/check_docs.py` passes
- [ ] `python3 -m unittest discover -s scripts/tests -v` passes
- [ ] Docs updated where behaviour, process or decisions changed
- [ ] No secrets, credentials, personal data or customer data added
- [ ] No technology or architecture decision made without an approved decision (D-xxx)
- [ ] Security impact considered (docs/security/security-baseline.md)

## Evidence
<!-- Paste command output tails, or state why a check could not run. -->

## Risk and rollback
<!-- What could go wrong; how to revert (usually: revert the squash commit). -->

## Owner approval needed?
<!-- Yes/No. If yes, reference the owner's decision (D-034: approvals come from the owner in the current Claude project). -->
