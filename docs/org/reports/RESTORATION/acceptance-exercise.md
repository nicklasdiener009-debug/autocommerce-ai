# Restoration acceptance exercise (2026-12-11)

Status: record
Owner: CEO

Phase E of the owner's [permanent operating instruction](../../prompts/OPERATING-INSTRUCTION-2026-12-11.md), section 38. Separate from the checklist and from the [restoration report](RESTORATION-REPORT.md).

## Task chosen
A real backlog need created by the restoration itself, not invented product work: the owner's new status vocabulary (section 22) and the durable checklist file (section 24) had no tooling. `scripts/org/checklist_progress.py` only knew the PROMPT-000 statuses, and nothing checked a checklist file. Contract written first by the CEO: [SCHEMA.md](../../checklist/SCHEMA.md), committed as `9c02673` before any agent started.

## Assignments
| ID | Role | Model | Worktree and branch | Owned files | Result |
|---|---|---|---|---|---|
| AG-RST-01 | Tooling engineer | sonnet | `/home/user/wt/AG-RST-01`, `task/AG-RST-01-progress-v2` | `scripts/org/checklist_progress.py`, its test | `fe2573a`, revision `33c0034` |
| AG-RST-02 | Tooling engineer | sonnet | `/home/user/wt/AG-RST-02`, `task/AG-RST-02-validator` | `scripts/org/checklist_validate.py`, its test | `79a0f89`, revision `afc5e07` |
| AG-RST-03 | Independent code reviewer, read-only | opus | none (read-only) | none | review and re-review below |
| AG-RST-04 | Documentation clerk | haiku | main working tree | `docs/org/prompts/OPERATING-INSTRUCTION-2026-12-11.md` | verbatim copy, spot-checked by the CEO |

Each brief named the assignment ID, programme, stage, role, objective, context files, owned files, exclusions, the contract, required behaviour, required tests, gate commands, commit rules (no push, no merge) and the report format. The full briefs are kept in this session's record; their content is summarised here because the files they produced are the evidence.

## What actually ran
- **Concurrency (independently reproduced):** AG-RST-01 and AG-RST-02 were started in one call at about 15:45:35 UTC and overlapped: commits at 15:46:22 and 15:46:46 UTC in separate worktrees. Their revisions also ran together (about 15:54 UTC).
- **Worktrees:** the built-in `isolation: worktree` option was refused by this session's permission mode. The CEO created the two worktrees with `git worktree add` from `9c02673` and confined each agent to its own. Disclosed as a limitation.
- **Tests (independently reproduced by the CEO):** on the integrated head `1b7dd6b` (and again on `2cce2d7` after the CI step), `python3 -m unittest discover -s scripts/tests` ran 130 tests, all OK, on Python 3.13 and on Python 3.11 (the CI version). `python3 scripts/org/checklist_validate.py` → ok (48 requirements).

## Independent review (AG-RST-03, opus)
First review of `fe2573a` and `79a0f89`: verdict ACCEPT WITH FIXES for both. Genuine defects found, none planted:
| ID | Severity | Finding | Disposition |
|---|---|---|---|
| P1 | High | v2 percentages rounded half-to-even; the page rounds half up (3 of 48: 6.2 vs 6.3) | Fixed in `33c0034`; re-review compared 4,504,500 (n, d) pairs with the page formula: 0 mismatches |
| P2 | Medium | progress accepts files the validator rejects | Fixed as scoped: CI runs the validator (`2cce2d7`), docstring, SCHEMA.md and update-status.md say validate first |
| P3 | Low | empty or space-padded group keys | Fixed in both tools |
| P4 | Low | duplicated and weak tests, no rounding case | Fixed |
| V1 | Medium | lone surrogate in an id crashed with a traceback | Fixed in `afc5e07` |
| V2 | Medium | id pattern accepted a trailing newline | Fixed (fullmatch) |
| V3 | Low | timestamps accepted non-ASCII digits | Fixed |
| V4 | Medium | duplicate JSON keys silently dropped, so a hidden "VERIFIED" counted | Fixed in both tools |
| V5 | Low | `prs` entries not checked as numbers | Fixed |
| V7 | Low | one output line per cycle back edge (600-row dense graph: 179,700 lines) | Fixed: one line per strongly connected component (1 line, 0.25 s) |

Re-review of the integrated head `2cce2d7`: all ten fixed; v1 output byte-identical to the original script over 58 inputs; mutation check caught 10 of 11 deliberate breakages on a scratch copy (the 11th was an equivalent change); two new Low findings (N1 output line splitting on ids with control characters, N2 quadratic duplicate-key reporting) recorded as improvements A-009 and A-010. Verdict ACCEPT WITH FIXES, none blocking.

## CEO acceptance
The CEO read both diffs, re-ran the full tooling suite on Python 3.11 and 3.13, ran both tools on the real checklist file, and accepted the integrated head for a pull request. GitHub integration, CI on the exact head and the merge are recorded in the [restoration report](RESTORATION-REPORT.md) and in checklist rows RST-E03 and RST-E07.

## Checklist evidence
Rows RST-D03, RST-D08 and RST-E01..E08 carry this evidence in the page database and in `docs/org/checklist/programme-checklist.json`.

## Change log
- 2026-12-11 Created (organisation restoration, RST-E).
