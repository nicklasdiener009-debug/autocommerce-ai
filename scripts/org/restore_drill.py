#!/usr/bin/env python3
"""Backup restore drill automation (B134-04): one command, one PASS/FAIL file.

    python3 -I scripts/org/restore_drill.py --db ac_restore_drill [--seed-sql F] [--out /tmp/ac-restore-drill.md]

Wraps scripts/ops/restore_test.py (pg_dump -Fc, drop, create, pg_restore, full
fingerprint compare, append-only trigger probes) and adds a short table that
compares row counts and content checksums of the order and ledger tables before
and after. All sandbox guards of restore_test apply: the database must be named
ac_restore_*, local only, never a real backup. Exit 0 only if everything passed.
Standard library only.
"""
from __future__ import annotations

import argparse
import os
import sys
import tempfile
from pathlib import Path
from typing import Mapping, Sequence

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "ops"))
import restore_test as rt  # noqa: E402

# Tables whose before/after rows and checksums are shown first (substring match).
FOCUS = ("order", "financial", "ledger", "invoice", "payment")


def focus_rows(before: Mapping, after: Mapping) -> list[tuple[str, str, str]]:
    """Rows (table, PASS|FAIL, detail) for order and ledger tables."""
    bt, at = before.get("tables", {}), after.get("tables", {})
    rows = []
    for name in sorted(bt):
        if not any(k in name for k in FOCUS):
            continue
        b, a = bt[name], at.get(name)
        if a is None:
            rows.append((name, "FAIL", "table missing after restore"))
        elif (b["rows"], b["md5"]) != (a["rows"], a["md5"]):
            rows.append((name, "FAIL", f"rows {b['rows']}->{a['rows']}, checksum differs"))
        else:
            rows.append((name, "PASS", f"rows={b['rows']} checksum equal"))
    return rows


def render(report: "rt.DrillReport", rows: Sequence[tuple[str, str, str]]) -> str:
    ok = report.ok and all(r == "PASS" for _, r, _ in rows)
    out = ["# Restore drill", "", f"Result: **{'PASS' if ok else 'FAIL'}** (db {report.db})", ""]
    out += ["| Step | Result |", "|---|---|"]
    out += [f"| {s.name} | {'PASS' if s.ok else 'FAIL'} |" for s in report.steps]
    out += ["", "| Order/ledger table | Result | Detail |", "|---|---|---|"]
    out += [f"| {t} | {r} | {d} |" for t, r, d in rows] or ["| (none found) | - | - |"]
    return "\n".join(out) + "\n"


def run_drill(db: str, seed_sql: str | None, out: str, env: Mapping[str, str] = os.environ,
              run: "rt.Runner" = rt.default_runner) -> int:
    with tempfile.TemporaryDirectory(prefix="ac-restore-") as tmp:
        report = rt.drill(db, env, Path(seed_sql) if seed_sql else None, Path(tmp), run)
    rows = focus_rows(report.before or {}, report.after or {})
    text = render(report, rows)
    Path(out).write_text(text, encoding="utf-8")
    ok = report.ok and all(r == "PASS" for _, r, _ in rows)
    print(f"restore drill {'PASS' if ok else 'FAIL'}: {out}")
    return 0 if ok else 1


def main(argv: Sequence[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--db", required=True)
    ap.add_argument("--seed-sql")
    ap.add_argument("--out", default="/tmp/ac-restore-drill.md")
    args = ap.parse_args(argv)
    old = os.umask(0o077)
    try:
        return run_drill(args.db, args.seed_sql, args.out)
    finally:
        os.umask(old)


if __name__ == "__main__":
    sys.exit(main())
