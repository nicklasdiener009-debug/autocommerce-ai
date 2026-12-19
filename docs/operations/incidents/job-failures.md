# Alert: job_failures (SEV2/SEV3)

**Meaning.** A scheduled job recorded 3 or more failures in the last hour (`ops_job_failure`). The key is the job name.
**Who acts.** Operator.
**Safe first step.** Find the job in the backend log: `journalctl -u <backend-unit> | grep "<job name>" | tail -50`. Fix the cause (usually a dependency down: Postgres, Redis, Stripe, supplier). Jobs are idempotent and retry on their next run.
**Do NOT.** Run the job body by hand against production, or truncate `ops_job_failure` to silence the alert.
**Safe to ignore.** A low-value job (see [launch-week-alerts.md](../launch-week-alerts.md) rows 12 and 13) that clears on its own after an outage you already know about. Not safe: `ac-detect-unreconciled-payments` (payments may be unseen: treat as P1).
