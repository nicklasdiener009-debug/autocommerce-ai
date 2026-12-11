# AG-015-03a brief: backup and restore test, incident procedures, observability plan

Status: authoritative
Owner: CEO

Stage PROMPT-015 (owner prompt sections 95-97). Rules: [common](AG-0915-00-common-rules.md) and [wave 2 addendum](AG-0915-W2-common-addendum.md). Risk: medium. Reviewer: Opus. Checklist rows: P015-07 (plan part), P015-08, P015-09. The security hardening review and activation plan (P015-06, P015-10) come later, after wave 2.

## Goal
The owner can recover data and handle incidents with written, tested procedures, and knows what is observable today and what is missing.

## Owned paths
`docs/operations/backup-restore.md`, `docs/operations/incident-response.md`, `docs/operations/observability.md`, `scripts/ops/` (Python 3.11 stdlib only, tests in `scripts/tests/`). Read `docs/operations/` first and extend existing documents instead of duplicating them (link to them).

## Deliverables
1. Backup and restore: procedure for Postgres (pg_dump/pg_restore) and Redis (what is safe to lose), plus a real controlled restore test in the cloud container: create a database with the backend migrations and synthetic data, dump, drop, restore, verify row counts and a few checksums with a script in `scripts/ops/`. Record the real output in the document (evidence class: independently reproduced in a sandbox, not production).
2. Incident response: severities, who decides, first steps per incident type (payment webhook failures, duplicate supplier orders, wrong prices, data leak between stores, governance pause), using the real pause switches and admin routes that exist (name them; mark planned ones as planned).
3. Observability: inventory of current logs, health checks and correlation ids in the code (cite files), the gaps, and a proposal for alerts using only free tooling.
4. `python3 scripts/check_docs.py` and the scripts unit tests pass.

## Out of scope
Production access, paid monitoring, changing backend code.
