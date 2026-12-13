# AutoCommerce AI — Organisation Knowledge System (authoritative)

Status: authoritative
Owner: CEO

This folder (`docs/org/` in the repository) is the single source of truth for how the AutoCommerce AI development organisation works from the merge of PR #1 into main (D-012). From then on the older copy in the project folder `/mnt/project-files/autocommerce/org/` is frozen and not authoritative.
Owner: Nicklas Diener. CEO: the Claude session running each prompt thread (see 03-organisation.md).

## Authority rules
1. Status of prompt requirements lives ONLY in the prompt's checklist artifact database (one per prompt). Files never override it.
2. Rules, registers and procedures live ONLY in this folder. Chat messages, agent reports and memory notes are inputs, not authority.
3. A record is changed by editing it in place and adding a line to its "Change log". Superseded content is struck or moved to an "Archive" section, never left looking current.
4. Agents read only the files their brief names. They never edit 02-constitution.md or registers/decisions.md; they propose changes in their completion report.

## Index
| File | Purpose |
|---|---|
| 01-environment-audit.md | What the environment can really do (native / integration / buildable / unavailable) |
| 02-constitution.md | Objectives, principles, approval rules, security and technical standards |
| 03-organisation.md | Structure, CEO and CTO responsibilities, specialist role catalogue |
| 04-agent-lifecycle.md | Creation brief, execution rules, completion report, evaluation, statuses, closure |
| 05-model-routing.md | Model / effort / tool selection, Claude Code usage, cost rules |
| 06-project-foundation-audit.md | PROMPT-001 repository and environment audit |
| 07-token-efficiency-policy.md | Owner's permanent token and compute efficiency policy (D-023) |
| AGENT-QUICKSTART.md | One-page worker start: setup, touched-spec commands, ledger report, pitfalls |
| MIGRATION.md | Record of the PROMPT-001 migration from the project folder |
| procedures/update-status.md | The UPDATE STATUS reconciliation procedure |
| procedures/verification.md | Review, revision and acceptance workflow, completion gate |
| procedures/git-workspaces.md | Git, branches, worktrees, change control |
| procedures/security.md | Permission levels, forbidden actions, approvals, audit log |
| procedures/failure-recovery.md | Crashes, context handover, conflicts |
| templates/ | Agent brief, completion report, final report, CLAUDE.md for future repos |
| registers/ | Decisions, tasks, agents, risks, improvements, prompts, contracts, architecture, audit log |
| scripts/org/ (repo root) | Scripts the CEO uses (checklist_progress.py) |
| reports/ | Final reports per prompt and agent completion reports |
| prompts/ | Verbatim copy of each owner prompt, including the permanent operating instruction of 2026-12-11 (D-034) |
| checklist/ | Checklist page sources, the ac-checklist/2 format ([SCHEMA.md](checklist/SCHEMA.md)) and the durable checklist file |
| reports/RESTORATION/ | Capability audit, acceptance exercise and restoration report of 2026-12-11 |

## Prompt checklists
| Prompt | Checklist artifact |
|---|---|
| PROMPT-000 Multi-Agent Organisation | https://claude.ai/artifact/3vMxns6CKTUSa4EEGMsH5m |
| PROMPT-001 Project Foundation | https://claude.ai/artifact/8z6q15svS8KnCnmritPxhE |
| PROMPT-002 First Product Slice | https://claude.ai/artifact/KeBF6LSRMjNZwnYoUkBYh2 |
| All programmes from 2026-12-11 (restoration, PROMPT-004..008 reconciliation, PROMPT-009..015) | https://claude.ai/artifact/8hR9RE1vDdtdTZxukpxzt8 (slug `3e5499f4-7369-463b-9b5a-3d303b977181`; durable copy [checklist/programme-checklist.json](checklist/programme-checklist.json)) |

The PROMPT-000..002 links above, and the PROMPT-003/004 and programme pages named in registers/prompts.md, belonged to the previous Claude account. The programme master page (`G7eAEtKYfh8Eo61uz9NxM5`) returned "not found" on 2026-12-11; the others are assumed unreachable. Their page sources stay in `checklist/` as history; their statuses are lost.

## Change log
- 2026-11-25 Created during PROMPT-000 (CEO).
- 2026-11-26 Migrated into repository docs/org (PROMPT-001, T-001-01); paths updated; no rule changed.
- 2026-11-26 PROMPT-001 CEO: authority sentence names docs/org (D-012); PROMPT-001 checklist row; index rows for 06 audit and MIGRATION.md.
- 2026-11-26 PROMPT-001 CEO (review fixes): effective date of D-012 stated (F-05).
- 2026-11-26 PROMPT-002 CEO: PROMPT-002 checklist row.
- 2026-11-27 PROMPT-002 CEO: 07-token-efficiency-policy.md added (D-023).
- 2026-12-11 Restoration CEO: new checklist page, old links marked unreachable, index rows for checklist/, prompts/ and reports/RESTORATION/.
