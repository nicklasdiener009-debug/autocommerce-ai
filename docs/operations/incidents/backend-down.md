# Alert: backend_down (SEV1)

**Meaning.** `GET /ready` failed twice in a row. Customers cannot check out.
**Who acts.** Owner is e-mailed; the operator (or the development CEO with the owner's access) investigates.
**Safe first step.** `curl -fsS https://<host>/health` and `/ready`; then `systemctl status` / `docker compose ps` for backend, Postgres and Redis on the VM ([troubleshooting.md](../troubleshooting.md), [staging-runbook.md](../staging-runbook.md) section 9). Restart only the failed service. If the cause is unclear, activate the pause switch (stopping is always allowed, [incident-response.md](../incident-response.md) section 3).
**Do NOT.** Restore a backup to "fix" it, run migrations by hand, or delete data. A restore erases the containment pause: re-activate it before starting the worker ([backup-restore.md](../backup-restore.md)).
**Safe to ignore.** Only during a planned deploy or restart, when it clears within 10 minutes.
