# Completion report — AG-015-03a

Status: authoritative
Owner: CEO

1. Assignment: [AG-015-03a brief](briefs/AG-015-03a-brief.md): backup and restore procedure with a real controlled restore test, incident procedures, observability plan (checklist rows P015-07 plan part, P015-08, P015-09). Base `claude/prompt-009-015-wave-1` at `c39b4e8`.
2. Work completed:
   - [backup-restore.md](../../../operations/backup-restore.md): data inventory, Redis "safe to lose" rules, proposed RPO/RTO/frequency/retention/encryption/access (GUESS until the owner confirms), backup and restore procedure (links to staging runbook sections 9-10, no duplication), what to reconcile after restoring an older snapshot, and the restore test with real output.
   - [incident-response.md](../../../operations/incident-response.md): severities, roles and who decides, real controls (pause routes, supplier status, supplier order trace/reconcile/reset, exceptions, reservations, approvals, finance) and planned ones, procedures for the five brief types plus the other PROMPT-015 section 97 types.
   - [observability.md](../../../operations/observability.md): inventory of health checks, log scopes and events, correlation ids with file references; gaps G1-G9; outbound alert proposal (VM probe + dead-man's switch), anti-flood rules, proposed SLOs.
   - `scripts/ops/restore_test.py` (stdlib): `fingerprint`, `compare`, `drill` (seed, fingerprint, `pg_dump -Fc`, `dropdb`, confirm gone, `createdb`, `pg_restore --exit-on-error`, fingerprint, compare, append-only trigger probe). Refuses databases not named `ac_restore_*` and non-local hosts.
   - `scripts/ops/restore_synthetic.sql`: simulation rows for ledger, reconciliation, exceptions and pauses.
3. Files created: the three docs above, `scripts/ops/restore_test.py`, `scripts/ops/restore_synthetic.sql`, `scripts/tests/test_restore_test.py`, this report.
4. Files modified: none.
5. Important decisions:
   - Index and constraint definitions are compared after removing casts, parentheses and whitespace. The first real run failed on two definitions that Postgres re-deparses after a restore with the same meaning (`workflow_execution` partial index, `lifecycle_event_state_range` check). Row data is compared strictly (MD5 per row, order independent).
   - Alerts go outbound from the VM because the staging design is private (no public endpoint for an uptime checker).
6. Tests performed (exact commands):
   - `pnpm db:migrate` and `pnpm seed:demo` on a fresh local database `ac_restore_wave1` (Postgres 16.15, Node 26.13.1 verified against SHASUMS256)
   - `python3 -I scripts/ops/restore_test.py drill --db ac_restore_wave1 --seed-sql scripts/ops/restore_synthetic.sql --report /tmp/drill3.json`
   - negative checks: `fingerprint` / one product title changed / `fingerprint` / `compare`; `drill --db autocommerce`; `PGHOST=db.example.com drill ...`
   - `python3 -m unittest discover -s scripts/tests`
   - `python3 scripts/check_docs.py`
   - gitleaks v8.18.4 (`detect --no-git`) on the new files
7. Test results: drill `RESTORE DRILL OK`: 206 tables, 1,310 rows, 8 sequences, 820 indexes, 416 constraints, 8 triggers identical, digest `cf74a459425227ad`; 4 append-only tables blocked a DELETE after the restore; dump 620,741 bytes, restore 1.11 s. Negative checks: compare exit 1 (`content checksum differs`), both guard refusals before any command. Unit tests: 154 passed (24 new). check_docs: exit 0. gitleaks: no leaks.
8. Known defects: none in the script. Coverage was not measured (no coverage tool in the stdlib-only scripts setup); 24 unit tests cover the guard, every drill step's failure path, compare, normalisation and the CLI.
9. Remaining work: the VM probe script and alert channel (with the deployment prompt, owner chooses the channel); readiness route (G1) and `request_id` in app logs (G3) for a backend package; decision on IP and user agent in Medusa's access log (G4); staging runbook sections 9-10 could link to backup-restore.md (lead-owned file, not edited).
10. Risks: proposed RPO/RTO and SLOs are GUESSES until the owner confirms them; the pause scopes `price_changes`, `publication`, `advertising`, `customer_messages` do not stop anything yet (no caller of `authorize` for those actions on wave 1), documented as planned.
11. Dependencies: none for these docs; the procedures name wave 1 routes and must be re-checked when wave 2 adds price, campaign, publication and store-registry controls.
12. Confidence and limitations: evidence class *independently reproduced in a sandbox*, not production. Not proven: restic/B2, production-sized data, real RTO, Postgres 17 (staging image), order rows (demo seed has none). Healthchecks.io free plan details come from search results; the official page could not be fetched from the cloud session (host not allowed).
13. Recommended next steps: lead review; freeze the incident and backup content into the activation plan (P015-10); add a contract line for a readiness route.
14. Git branch and commit reference: `task/AG-015-03a-backup-incident-observability` (head in the message to the lead).

## Fix round (IR-W2-04, ACCEPT WITH FIXES)
Merged `origin/main` 4076b02 (merge, no rebase; clean). All findings fixed in one round:
- **H1** backup-restore.md section 4: the restore erases the containment pause (it lives in `pause_switch_event`); step 6 now starts only `backend`, re-activates `global`, confirms it with `GET /admin/ac/governance/pauses?active_only=true`, then starts `worker`, then `storefront`/`stripe-cli`. Same note in section 5 and in incident-response.md (Database failure, Data corruption).
- **M1** trigger query now includes `%no_truncate` and states 8 rows (4 + 4); verified on the restored drill database: 8.
- **M2** `docs/operations/staging/backup.sh` (lead-owned file, changed at the lead's request) records `financial_entry`, `ops_exception`, `order`, `product`, `supplier_order` row counts in `backup-status` (non-fatal, approximate); the count SQL was run against the local drill database. `restore_test.py fingerprint --compose-file docker-compose.staging.yml` runs psql through `docker compose exec -T` (unit-tested, not run against a real stack).
- **M3** sandbox guard refuses non-loopback `PGHOSTADDR`, any `PGSERVICE`/`PGSERVICEFILE` and multi-host `PGHOST`; new `server_is_local` step checks `inet_server_addr()` before `pg_dump`/`dropdb`. Tests added; `PGHOSTADDR=192.0.2.1 drill` verified to stop at the guard.
- **L1** `supplier-sync` and `validation` scopes added; G8 narrowed to catalogue import and scripts. **L2** grouping limit documented in the docstring and doc. **L3** probe counts only the trigger's `is not allowed` error; TRUNCATE is probed on every `*_no_truncate` table. **L4** references moved to `main` 4076b02 (authorize callers re-checked). **L5** doc explains which values change between runs (synthetic tables reproduce: `financial_entry` `08df77af19fa`, `ops_exception` `fba2a56017d5`, `pause_switch_event` `4eb0422a6d19`, same as the first run and the review).

Gates after the fix round: drill on the merged tree `RESTORE DRILL OK` (206 tables, 1,310 rows, 8 DELETE/TRUNCATE probes blocked, restore 0.79 s); `python3 -m unittest discover -s scripts/tests` 160 OK (30 in test_restore_test.py); `python3 scripts/check_docs.py` exit 0; `sh -n backup.sh` ok.

## Change log
- 2026-12-11 AG-015-03a: created.
- 2026-12-11 AG-015-03a: fix round for IR-W2-04.
