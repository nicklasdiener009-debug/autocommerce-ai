# Migration record — PROMPT-000 organisation into docs/org

Status: record
Owner: CEO

Task T-001-01 (PROMPT-001). Source: `/mnt/project-files/autocommerce/org/` (read-only). Commit 1 (`d396231`) imported the files verbatim; the edits below were made afterwards, in files only. "Policy affected" is "no" for every row: no rule's meaning was changed.

Scope note (CEO, review F-03): this table records T-001-01 only. CEO commit 9418c42 then added new rules, each logged in its file's change log and listed in PR #1: collaboration rules in 05-model-routing.md, brief template sections, completion-report item 14, UPDATE STATUS design change A-006, and git-workspaces 'main is protected' as a process rule (D-011).

Not migrated (by instruction): CLI `*.json` outputs, `checklist/` (html + seed json), `__pycache__`, `tools/org-demo.bundle`, and `reports/PROMPT-001/` (CEO-owned, already in the repo).

| Source path | Repo path | sha256 of source | sha256 of repo copy after commit 1 | Edits after commit 1 | Policy affected |
|---|---|---|---|---|---|
| org/README.md | docs/org/README.md | `b50d5bd7e54c0da62a9fa69201400002efee0abf4b8f32d7fc0e6ee665b1fa76` | `b50d5bd7e54c0da62a9fa69201400002efee0abf4b8f32d7fc0e6ee665b1fa76` | path fix; front block (Status: authoritative, Owner: CEO); change log line | no |
| org/01-environment-audit.md | docs/org/01-environment-audit.md | `46efadea0ef437a97a919ce1232affde73de1dae7df4bdda12e0ff1df674e63a` | `46efadea0ef437a97a919ce1232affde73de1dae7df4bdda12e0ff1df674e63a` | front block (Status: record, Owner: CEO); change log line | no |
| org/02-constitution.md | docs/org/02-constitution.md | `df10117d4706ae640fb418bef7ae1e860dfb4b4659f4ce1173638f340b115f02` | `df10117d4706ae640fb418bef7ae1e860dfb4b4659f4ce1173638f340b115f02` | front block (Status: authoritative, Owner: CEO); change log line | no |
| org/03-organisation.md | docs/org/03-organisation.md | `e5e1b271f0941f7b8ccfc4a9a53d4d311ddf029f1ead210bf2dbfec3812091f6` | `e5e1b271f0941f7b8ccfc4a9a53d4d311ddf029f1ead210bf2dbfec3812091f6` | front block (Status: authoritative, Owner: CEO); change log line | no |
| org/04-agent-lifecycle.md | docs/org/04-agent-lifecycle.md | `ce0bc4bde712201c06accc15a2e267088de61aaca39787314b712e815349a964` | `ce0bc4bde712201c06accc15a2e267088de61aaca39787314b712e815349a964` | front block (Status: authoritative, Owner: CEO); change log line | no |
| org/05-model-routing.md | docs/org/05-model-routing.md | `5e54c8cade917a6c99c481c3652801f77903c3256436c297774070ad0e16b563` | `5e54c8cade917a6c99c481c3652801f77903c3256436c297774070ad0e16b563` | front block (Status: authoritative, Owner: CEO); change log line | no |
| org/procedures/failure-recovery.md | docs/org/procedures/failure-recovery.md | `16ae8553175f96c3951c9791cad87bb734a9449f313bfd4e2cbb820f5cbf0276` | `16ae8553175f96c3951c9791cad87bb734a9449f313bfd4e2cbb820f5cbf0276` | front block (Status: authoritative, Owner: CEO); change log line | no |
| org/procedures/git-workspaces.md | docs/org/procedures/git-workspaces.md | `cc05cf25bf67722b5bc1fa024d0256bf93d69c933c41667b9460af224d23cd11` | `cc05cf25bf67722b5bc1fa024d0256bf93d69c933c41667b9460af224d23cd11` | front block (Status: authoritative, Owner: CEO); change log line | no |
| org/procedures/security.md | docs/org/procedures/security.md | `3a97c15406c7e6be9b1684ba1854ec6ae6d6c43ece5038bc91c92057cf9df84e` | `3a97c15406c7e6be9b1684ba1854ec6ae6d6c43ece5038bc91c92057cf9df84e` | front block (Status: authoritative, Owner: CEO); change log line | no |
| org/procedures/update-status.md | docs/org/procedures/update-status.md | `d78f2dfdf76caf66a09f03174ccf3d06768495549c610050e73b0bb407b64a92` | `d78f2dfdf76caf66a09f03174ccf3d06768495549c610050e73b0bb407b64a92` | path fix; front block (Status: authoritative, Owner: CEO); change log line | no |
| org/procedures/verification.md | docs/org/procedures/verification.md | `9aa436c79677b84c4b11564bc287fd7f173b3a101e3dfc0f6d9ded39bbe5a5df` | `9aa436c79677b84c4b11564bc287fd7f173b3a101e3dfc0f6d9ded39bbe5a5df` | front block (Status: authoritative, Owner: CEO); change log line | no |
| org/registers/agents.md | docs/org/registers/agents.md | `09193ed7fbd905fcf77dca6bfdd9d54668f4ac78e09cce48de13382ab42ce27b` | `09193ed7fbd905fcf77dca6bfdd9d54668f4ac78e09cce48de13382ab42ce27b` | front block (Status: authoritative, Owner: CEO); change log line | no |
| org/registers/architecture.md | docs/org/registers/architecture.md | `61b4e0579d8fa34e2c9ad9c2ec5046d0018d11a50b660ea8edd14d650c45b0ac` | `61b4e0579d8fa34e2c9ad9c2ec5046d0018d11a50b660ea8edd14d650c45b0ac` | front block (Status: authoritative, Owner: CEO); change log line | no |
| org/registers/audit-log.md | docs/org/registers/audit-log.md | `5640f79dd12dabbb78a76b9ea47e08f46026c34313ac9efd01d4bebd6c79a3e0` | `5640f79dd12dabbb78a76b9ea47e08f46026c34313ac9efd01d4bebd6c79a3e0` | front block (Status: authoritative, Owner: CEO); change log line | no |
| org/registers/contracts.md | docs/org/registers/contracts.md | `1858cb59ad278eb0e32abb89d1870ab752adc8c24c99699f6679daf1a59ae579` | `1858cb59ad278eb0e32abb89d1870ab752adc8c24c99699f6679daf1a59ae579` | front block (Status: authoritative, Owner: CEO); change log line | no |
| org/registers/decisions.md | docs/org/registers/decisions.md | `2bb2d05bff53a3e098e63f051f63aa9eea510e761ea53376a71b8158fe6af934` | `2bb2d05bff53a3e098e63f051f63aa9eea510e761ea53376a71b8158fe6af934` | front block (Status: authoritative, Owner: CEO); change log line | no |
| org/registers/improvements.md | docs/org/registers/improvements.md | `b1b3cbed14ba688760d5b94e16c8f08af8cacdaef7da386b4a3c7d32ab85fb02` | `b1b3cbed14ba688760d5b94e16c8f08af8cacdaef7da386b4a3c7d32ab85fb02` | path fix; front block (Status: authoritative, Owner: CEO); change log line | no |
| org/registers/prompts.md | docs/org/registers/prompts.md | `25914dd8b95f4c854cf0d6a1fdab14bb25436e7db4bdf631c76dcfa28da74685` | `25914dd8b95f4c854cf0d6a1fdab14bb25436e7db4bdf631c76dcfa28da74685` | front block (Status: authoritative, Owner: CEO); change log line | no |
| org/registers/risks.md | docs/org/registers/risks.md | `7ef87f7b33d12d0ca2ce15696f17b3ab8a17f3694a97b1258814caa8c104b00f` | `7ef87f7b33d12d0ca2ce15696f17b3ab8a17f3694a97b1258814caa8c104b00f` | front block (Status: authoritative, Owner: CEO); change log line | no |
| org/registers/tasks.md | docs/org/registers/tasks.md | `01717f155aa63421c1d16f4546ce01bb49114813af00bc90d3203e606b11f431` | `01717f155aa63421c1d16f4546ce01bb49114813af00bc90d3203e606b11f431` | path fix; front block (Status: authoritative, Owner: CEO); change log line | no |
| org/templates/CLAUDE.md.template | docs/org/templates/CLAUDE.md.template | `497e3818bbcf40295b738daee49e76d70399a4681c659e87947a2a52f3965519` | `497e3818bbcf40295b738daee49e76d70399a4681c659e87947a2a52f3965519` | path fix; change log line | no |
| org/templates/agent-brief.md | docs/org/templates/agent-brief.md | `6a14a55e0e4bed06f9d6095404bb85c946f8acfb1b8cff949ce36467bdb59392` | `6a14a55e0e4bed06f9d6095404bb85c946f8acfb1b8cff949ce36467bdb59392` | front block (Status: authoritative, Owner: CEO); change log line | no |
| org/templates/completion-report.md | docs/org/templates/completion-report.md | `c75cc16e4f4bc1601dcc0d31c17e82284649b401b956db2cb0d59ef006867b58` | `c75cc16e4f4bc1601dcc0d31c17e82284649b401b956db2cb0d59ef006867b58` | front block (Status: authoritative, Owner: CEO); change log line | no |
| org/templates/final-report.md | docs/org/templates/final-report.md | `defb3761b302e47d61be96196a8bceb8ae1126e5586e58a7c29d3a21539fa684` | `defb3761b302e47d61be96196a8bceb8ae1126e5586e58a7c29d3a21539fa684` | front block (Status: authoritative, Owner: CEO); change log line | no |
| org/prompts/PROMPT-000.md | docs/org/prompts/PROMPT-000.md | `581ea3946f60c79524119c6d64b521e78e534a088f9574e3c145396c659a6f80` | `581ea3946f60c79524119c6d64b521e78e534a088f9574e3c145396c659a6f80` | front block (Status: record, Owner: CEO); change log line | no |
| org/reports/PROMPT-000/AG-000-01-brief.md | docs/org/reports/PROMPT-000/AG-000-01-brief.md | `1667d52e40af9a9a1829493922f7ece9a9c76e82c00ba1107327009a98896b82` | `1667d52e40af9a9a1829493922f7ece9a9c76e82c00ba1107327009a98896b82` | front block (Status: record, Owner: CEO); change log line | no |
| org/reports/PROMPT-000/AG-000-01-report-rev1.md | docs/org/reports/PROMPT-000/AG-000-01-report-rev1.md | `3f29c1118758027f788c6744ec8267cb7aaefcaa53bcb7cb91cf53c853074ecf` | `3f29c1118758027f788c6744ec8267cb7aaefcaa53bcb7cb91cf53c853074ecf` | front block (Status: record, Owner: CEO); change log line | no |
| org/reports/PROMPT-000/AG-000-01-report.md | docs/org/reports/PROMPT-000/AG-000-01-report.md | `4bbc0eee7abba1c4dfcffee37b2476bd4ce56cfd8bdb83c890fcc31756d5de02` | `4bbc0eee7abba1c4dfcffee37b2476bd4ce56cfd8bdb83c890fcc31756d5de02` | front block (Status: record, Owner: CEO); change log line | no |
| org/reports/PROMPT-000/AG-000-02-report.md | docs/org/reports/PROMPT-000/AG-000-02-report.md | `37b799f5e709f270ff35dda7f775ce4ccfb0eac31f9b0b81cdd5ff8ef6670bcf` | `37b799f5e709f270ff35dda7f775ce4ccfb0eac31f9b0b81cdd5ff8ef6670bcf` | front block (Status: record, Owner: CEO); change log line | no |
| org/reports/PROMPT-000/T-000-01-revision-1.md | docs/org/reports/PROMPT-000/T-000-01-revision-1.md | `63311c07d2282a72c8378514c18b83c095d82895b1258f05ce60d5df108be943` | `63311c07d2282a72c8378514c18b83c095d82895b1258f05ce60d5df108be943` | front block (Status: record, Owner: CEO); change log line | no |
| org/reports/PROMPT-000/ceo-doc-verification.txt | docs/org/reports/PROMPT-000/ceo-doc-verification.txt | `e0e3aed06d43eb7a9c5628fcba96d06f354455d615810715d6de61dddcf9ef0e` | `e0e3aed06d43eb7a9c5628fcba96d06f354455d615810715d6de61dddcf9ef0e` | none (unchanged) | no |
| org/reports/PROMPT-000/final-report.md | docs/org/reports/PROMPT-000/final-report.md | `81d468797cb9568e36e1c4c3883b1620c9a311b799af1f2ca35e37bf50c6546e` | `81d468797cb9568e36e1c4c3883b1620c9a311b799af1f2ca35e37bf50c6546e` | front block (Status: record, Owner: CEO); change log line | no |
| org/tools/checklist_progress.py | scripts/org/checklist_progress.py | `4a4d10c96596044ae02c8701cf1316d7d110ae4fc8e9e10bf0eb5e55275d46e6` | `4a4d10c96596044ae02c8701cf1316d7d110ae4fc8e9e10bf0eb5e55275d46e6` | none (unchanged) | no |
| org/tools/test_checklist_progress.py | scripts/tests/test_checklist_progress.py | `fbf174a97b9b05cd89531734182e101d443ff5f72c18e2b9724847bb3fe9dcc5` | `fbf174a97b9b05cd89531734182e101d443ff5f72c18e2b9724847bb3fe9dcc5` | import path + SCRIPT path adjusted so tests run from repo root (code only) | no |

Source and commit-1 hashes are identical for every row (checked with `sha256sum` before any edit).

## Edits applied after commit 1 (all files)
- Front block `Status:` / `Owner:` under the H1: `authoritative` for README, 02–05, procedures, registers, templates; `record` for 01-environment-audit, prompts and reports (the brief fixes `record` for reports; 01 is an audit snapshot and prompts are verbatim sources). `Owner: CEO` everywhere. Not added to `templates/CLAUDE.md.template` (it is copied verbatim to the repo root) nor to the `.txt` report (unchanged).
- One Change log line appended to every changed file (a new `## Change log` section where none existed).
- Path fixes: `README.md` index row `tools/` → `scripts/org/`; `procedures/update-status.md`, `registers/improvements.md`, `registers/tasks.md`: `tools/checklist_progress.py` → `scripts/org/checklist_progress.py`; `templates/CLAUDE.md.template`: `/mnt/project-files/autocommerce/org/README.md` → `docs/org/README.md` and the two doc names made repo-relative.
- Template note: the front block / change log in `templates/agent-brief.md`, `completion-report.md`, `final-report.md` are inherited by documents copied from them; CEO to decide whether to strip them when instantiating (no rule affected). `templates/CLAUDE.md.template` also received a Change log line, which would be copied into a root CLAUDE.md.
- Historical records (`reports/PROMPT-000/*`, `registers/audit-log.md`, `registers/decisions.md` D-002, `registers/risks.md` R-005) still contain old `/mnt/project-files/...` or `tools/...` paths on purpose: they describe what was true at the time and are not rewritten.

## Stale statements needing CEO/owner decision
Not rewritten, per the migration rule. Each is now factually out of date or ambiguous after the move.
1. `procedures/git-workspaces.md` line 3: "no remote repository (GitHub not connected). Local git only…" — repo `nicklasdiener009-debug/autocommerce-ai` is attached. Also: "CI (to be set up in PROMPT-001)" and "Owner approval needed to create the repository" are now partly done/superseded.
2. `registers/decisions.md` D-002: authoritative store is `/mnt/project-files/autocommerce/org`; the decision itself says "Move docs into the repo once attached" — after merge docs/org is authoritative; a superseding decision (D-0xx, CEO + owner inform) is needed.
3. `README.md` ("single source of truth", Authority rule 2: rules live ONLY in this folder) now has two copies (repo and `/mnt/project-files`) until the old copy is retired.
4. `procedures/failure-recovery.md` line 8, `registers/risks.md` R-005, `01-environment-audit.md`, `procedures/git-workspaces.md` line 3: authoritative state / things to keep "in /mnt/project-files" and "copy deliverables to /mnt/project-files" — with a pushed repo the repo is the durable store.
5. `procedures/update-status.md` line 24: "must use files on local disk, not /mnt/project-files" — still true for ArtifactData, but the document location changed.
6. `README.md` Index: lists `reports/` as PROMPT-000 reports only and no `checklist/` or CLI JSON outputs; those stay in `/mnt/project-files` only. `registers/audit-log.md` mentions `tools/org-demo.bundle`, which was not migrated.
7. `reports/PROMPT-000/final-report.md` lines 5 and 30 list `/mnt/project-files/autocommerce/org/...` locations (record; unchanged).
8. Contract says `Status:` values are authoritative | proposed | awaiting owner approval | superseded; the brief requires `Status: record` for reports (and this migration used it for 01, prompts). `scripts/check_docs.py` does not validate Status values, so no conflict in CI; CEO may add `record` to the contract.

## Retirement of the old location
`/mnt/project-files/autocommerce/org` remains in place, unchanged, until the owner approves its retirement.

## Change log
- 2026-11-26 Created (PROMPT-001, T-001-01).
