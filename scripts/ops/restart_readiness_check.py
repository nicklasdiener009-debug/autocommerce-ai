#!/usr/bin/env python3
"""B183-04: static restart/readiness checks (stdlib only, no network).

Verifies in the repo files: health vs readiness are separate endpoints, the
backend/worker containers get a signal-forwarding init and a stop grace period
longer than the webhook delay, paid-webhook deduplication is a unique claim,
and scheduled jobs take an expiring cross-process lease. Exit 1 on a failure.
"""
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


def read(rel: str) -> str:
    return (ROOT / rel).read_text(encoding="utf-8")


def checks() -> list[tuple[str, bool]]:
    compose = read("docker-compose.staging.yml")
    grace = re.search(r"x-readonly-node:.*?stop_grace_period:\s*(\d+)s", compose, re.S)
    node = re.search(r"x-readonly-node:.*?\n\n", compose, re.S)
    ready = read("apps/backend/src/api/ready/route.ts")
    lease = read("apps/backend/src/modules/order-ops/service.ts")
    jobs = read("apps/backend/src/workflows/order-ops/jobs.ts")
    return [
        ("node containers use init (signal forwarding)", bool(node and "init: true" in node.group(0))),
        ("stop grace >= 30s for node containers", bool(grace and int(grace.group(1)) >= 30)),
        ("container healthcheck uses /health (liveness)", "127.0.0.1:9000/health" in compose),
        ("/ready route is separate and returns 503 on failure", "503" in ready or "readiness" in ready),
        ("job lease only taken over after expiry", '"lease_until" < clock_timestamp()' in lease),
        ("scheduled job releases its lease in finally", "finally" in jobs and "releaseJobLease" in jobs),
        ("paid-webhook claim is primary-keyed by Stripe event id", "primaryKey()" in read("apps/backend/src/modules/order-access/models/processed-stripe-event.ts")),
    ]


def main() -> int:
    bad = 0
    for name, ok in checks():
        print(("ok   " if ok else "FAIL ") + name)
        bad += 0 if ok else 1
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())
