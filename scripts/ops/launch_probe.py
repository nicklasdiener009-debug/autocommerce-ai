#!/usr/bin/env python3
"""Launch-week alert rules (B126-04), pure and offline.

Evaluates the rules of docs/operations/launch-week-alerts.md over inputs the
caller collects (health result, recent backend log lines, last-run age of the
scheduled jobs). It makes no network call and sends nothing: delivery is the
owner's decision (observability.md section 3). Stdlib only.

Usage: launch_probe.py --health ok|fail [--job NAME=AGE_MINUTES ...] < logfile
Exit code 0 when no rule fires, 1 otherwise. Prints one `SEV rule` line each.
"""
from __future__ import annotations

import argparse
import sys

# Log events that page (line fragment, rule, severity). Fragments are the
# `[scope] event` prefix written by formatLog in apps/backend/src/lib/log.
EVENT_RULES = [
    ("[stripe-webhook] payment.amount_mismatch", "payment_amount_mismatch", "P1"),
    ("[stripe-webhook] payment.binding_mismatch", "payment_binding_mismatch", "P1"),
    ("[stripe-webhook] payment.orphaned", "payment_orphaned", "P1"),
    ("[notifications] payment.unreconciled", "payment_unreconciled", "P1"),
    ("[notifications] detection.failed", "detection_failed", "P1"),
    ("[notifications] notification.failed", "operator_notification_undelivered", "P1"),
    ("[supplier_order] exception.open_failed", "supplier_exception_lost", "P1"),
    ("[supplier_order] event.emit_failed", "supplier_event_lost", "P1"),
    ("[stripe-webhook] webhook.dedupe_unavailable", "webhook_dedupe_down", "P2"),
    ("[stripe-webhook] webhook.lookup_failed", "webhook_lookup_failed", "P2"),
    ("[checkout] start.failed", "checkout_start_failed", "P2"),
    ("[checkout] attention.emit_failed", "attention_emit_failed", "P2"),
    ("[checkout] attention.mark_failed", "attention_mark_failed", "P2"),
    ("[order-status] stripe_unavailable", "stripe_unavailable", "P2"),
    ("supplier_sync.run_abandoned", "supplier_run_abandoned", "P2"),
    ("supplier_http_failed", "supplier_http_failed", "P2"),
    ("supplier_stock_mass_zero_held", "stock_mass_zero_held", "P2"),
    ("[finance_ledger] producer.record_failed", "ledger_record_failed", "P2"),
    ("[finance_ledger] backfill.failed", "ledger_backfill_failed", "P2"),
    ("[rate-limit] rate_limit.in_memory", "rate_limit_in_memory", "P2"),
    ("[support-intake] contact.hash_key_missing", "intake_hash_key_missing", "P2"),
    ("[privacy-request] orphan_case_unflagged", "privacy_case_unflagged", "P2"),
]
REJECTED = "[stripe-webhook] webhook.rejected"
REJECTED_LIMIT = 5  # per probe window (15 minutes of lines)

# Scheduled jobs and how stale (minutes) their last run may be.
JOB_MAX_AGE = {
    "ac-detect-unreconciled-payments": 15,
    "ac-notification-retries": 5,
    "ac-supplier-sync-scheduler": 15,
}


def evaluate(health_ok: bool, lines: list[str], job_age_min: dict[str, float]):
    fired: list[tuple[str, str]] = []
    if not health_ok:
        fired.append(("P1", "backend_down"))
    for fragment, rule, sev in EVENT_RULES:
        if any(fragment in ln for ln in lines):
            fired.append((sev, rule))
    if sum(REJECTED in ln for ln in lines) > REJECTED_LIMIT:
        fired.append(("P2", "webhook_rejected_burst"))
    for job, limit in JOB_MAX_AGE.items():
        age = job_age_min.get(job)
        if age is None or age > limit:
            fired.append(("P1", f"stale_job:{job}"))
    return fired


def main(argv: list[str]) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--health", choices=["ok", "fail"], required=True)
    ap.add_argument("--job", action="append", default=[], metavar="NAME=MINUTES")
    args = ap.parse_args(argv)
    ages = {}
    for item in args.job:
        name, _, val = item.partition("=")
        ages[name] = float(val)
    fired = evaluate(args.health == "ok", sys.stdin.read().splitlines(), ages)
    for sev, rule in fired:
        print(sev, rule)
    return 1 if fired else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
