# Alert: backup stale or failed (SEV2)

**Meaning.** `BACKUP_FAILED` exists on the VM, or `backup-status` is older than 26 hours.
**Who acts.** Operator.
**Safe first step.** On the VM: `journalctl -u autocommerce-backup -n 100`, check disk space (`df -h`) and read `backup-status`. Fix the cause (full disk, Postgres auth) and run the backup unit once: `systemctl start autocommerce-backup`. Then run the restore drill monthly check ([backup-restore.md](../backup-restore.md)).
**Do NOT.** Delete old backups to make room before a fresh one succeeds; skip the restore drill; run `restore_test.py` against anything not named `ac_restore_*`.
**Safe to ignore.** Only while the VM is deliberately stopped.
Status: rule `backup_stale` reads `BACKUP_STATUS_FILE` (mtime) and `BACKUP_FAILED_FILE` when set.
