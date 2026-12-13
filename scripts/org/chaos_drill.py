#!/usr/bin/env python3
"""Crash-recovery (chaos) drill for the backend (B136-08).

Runs apps/backend/integration-tests/http/chaos-drill.spec.ts on the LOCAL stack
(Postgres + Redis from scripts/org/cloud_setup.py; Stripe and the supplier are
local fixtures, nothing leaves the machine) and prints a PASS/FAIL table from
the JSON report the spec writes. Each scenario kills the backend process with
SIGKILL mid-operation (checkout, webhook, supplier sync, refund, retention),
restarts it and checks that no order, payment, refund, ledger entry or stock
reservation was lost or duplicated.

    source /tmp/ac-env.sh
    python3 scripts/org/chaos_drill.py              # run, table, exit 1 on FAIL
    python3 scripts/org/chaos_drill.py --only C4    # one scenario (jest -t)
    python3 scripts/org/chaos_drill.py --report /tmp/ac-chaos/chaos-drill-report.json
                                                    # table of an earlier run

Takes about 7 minutes (two scenarios wait out real lock leases). The jest log
goes to /tmp/ac-chaos/jest.log, child logs to /tmp/ac-chaos/child-N.log.
Standard library only (scripts/ rule).
"""
from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
BACKEND = os.path.join(ROOT, "apps", "backend")
SPEC = "integration-tests/http/chaos-drill.spec.ts"
OUT_DIR = "/tmp/ac-chaos"
DEFAULT_REPORT = os.path.join(OUT_DIR, "chaos-drill-report.json")


def scenario_ok(s: dict) -> bool:
    return bool(s.get("checks")) and all(c.get("ok") for c in s["checks"])


def render(report: dict) -> str:
    """Markdown table: one row per scenario, then the failed checks."""
    rows = [
        "| scenario | result | checks | s | crash point | recovery |",
        "|---|---|---|---|---|---|",
    ]
    failures: list[str] = []
    for s in report.get("scenarios", []):
        checks = s.get("checks", [])
        passed = sum(1 for c in checks if c.get("ok"))
        result = "PASS" if scenario_ok(s) else "FAIL"
        rows.append(
            "| %s | %s | %d/%d | %s | %s | %s |"
            % (
                s.get("id", "?"),
                result,
                passed,
                len(checks),
                s.get("seconds", "?"),
                s.get("crash_point", "").replace("|", "/"),
                s.get("recovery", "").replace("|", "/"),
            )
        )
        for c in checks:
            if not c.get("ok"):
                failures.append(
                    "- %s: %s%s"
                    % (s.get("id"), c.get("name"), " (%s)" % c["detail"] if c.get("detail") else "")
                )
    out = "\n".join(rows)
    if failures:
        out += "\n\nFailed checks:\n" + "\n".join(failures)
    notes = [
        "- %s: %s" % (s.get("id"), n)
        for s in report.get("scenarios", [])
        for n in s.get("notes", [])
    ]
    if notes:
        out += "\n\nNotes:\n" + "\n".join(notes)
    return out


def all_pass(report: dict) -> bool:
    scenarios = report.get("scenarios", [])
    return bool(scenarios) and all(scenario_ok(s) for s in scenarios)


def run(report_path: str, only: str | None) -> int:
    os.makedirs(OUT_DIR, exist_ok=True)
    if os.path.exists(report_path):
        os.remove(report_path)
    cmd = ["pnpm", "test:integration:http", SPEC, "--coverage=false"]
    if only:
        cmd += ["-t", only]
    env = dict(os.environ, CHAOS_REPORT=report_path)
    log = os.path.join(OUT_DIR, "jest.log")
    with open(log, "w", encoding="utf-8") as fh:
        code = subprocess.call(cmd, cwd=BACKEND, env=env, stdout=fh, stderr=subprocess.STDOUT)
    print("jest exit=%d log=%s" % (code, log))
    return code


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--report", help="only render this JSON report (no run)")
    ap.add_argument("--only", help="run scenarios matching this jest -t pattern")
    args = ap.parse_args(argv)
    path = args.report or DEFAULT_REPORT
    if not args.report:
        run(path, args.only)
    try:
        with open(path, encoding="utf-8") as fh:
            report = json.load(fh)
    except (OSError, ValueError) as e:
        print("FAIL: no readable report at %s (%s)" % (path, e))
        return 1
    print(render(report))
    ok = all_pass(report)
    print("\nDRILL %s" % ("PASS" if ok else "FAIL"))
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
