#!/usr/bin/env python3
"""Restore drill from the latest dump (B178-03).

Restores the newest ``*.dump`` of a directory into a scratch database named
``ac_restore_*`` (same guards as restore_test.py), then checks two things the
generic fingerprint drill does not name:

* row counts of the key tables are not below the counts the backup run
  recorded (``--expected`` JSON: {"order": 12, "product": 8, ...});
* order-number continuity: the Medusa ``order_display_id_seq`` sequence is at
  or above the highest ``order.display_id`` in the restored data, so the next
  order cannot reuse a number, and display ids have no gap or duplicate.

Python 3.11+ standard library only. ``check_restored`` is pure and unit-tested
with fixtures (scripts/tests/test_restore_check.py); psql and pg_restore run
through the same injectable runner as restore_test.py.
Usage: restore_check.py --dump-dir DIR --db ac_restore_x [--expected F.json]
"""

from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path
from typing import Mapping, Sequence

sys.path.insert(0, str(Path(__file__).resolve().parent))
import restore_test as rt  # noqa: E402

ORDER_SEQ = "order_display_id_seq"
KEY_TABLES = ("order", "product", "financial_entry", "supplier_order", "ops_exception")
DISPLAY_IDS_SQL = 'select display_id from "order" where display_id is not null order by display_id'


def latest_dump(dump_dir: Path) -> Path:
    dumps = sorted(dump_dir.glob("*.dump"), key=lambda p: (p.stat().st_mtime, p.name))
    if not dumps:
        raise rt.DrillError(f"no *.dump file in {dump_dir}")
    return dumps[-1]


def check_restored(
    fp: Mapping, display_ids: Sequence[int], expected: Mapping[str, int] | None = None
) -> list[str]:
    """Return failure lines; empty list means the restore passed."""
    fails: list[str] = []
    tables = fp.get("tables", {})
    for name, want in (expected or {}).items():
        got = tables.get(name, {}).get("rows")
        if got is None:
            fails.append(f"table {name} missing after restore")
        elif got < want:
            fails.append(f"table {name}: {got} rows, backup recorded {want}")
    seq = fp.get("sequences", {}).get(ORDER_SEQ)
    ids = list(display_ids)
    if len(ids) != len(set(ids)):
        fails.append("order display_id has duplicates")
    if ids:
        top = max(ids)
        missing = sorted(set(range(min(ids), top + 1)) - set(ids))
        if missing:
            fails.append(f"order display_id gap: {missing[:5]}")
        if seq is None:
            fails.append(f"sequence {ORDER_SEQ} missing")
        elif seq == "null" or int(seq) < top:
            fails.append(f"sequence {ORDER_SEQ}={seq} is below highest display_id {top}")
    return fails


def run_latest(
    dump_dir: Path, db: str, expected: Mapping[str, int], env: Mapping[str, str], run: rt.Runner = rt.default_runner
) -> list[str]:
    rt.check_sandbox(db, env)
    rt.check_server_local(run, db)
    dump = latest_dump(dump_dir)
    rt._must(run, ["dropdb", "--if-exists", db], "dropdb")
    rt._must(run, ["createdb", db], "createdb")
    rt._must(run, ["pg_restore", "--exit-on-error", "--no-owner", "-d", db, str(dump)], "pg_restore")
    fp = rt.fingerprint(run, db)
    ids = [int(r[0]) for r in rt.psql(run, db, DISPLAY_IDS_SQL)]
    return check_restored(fp, ids, expected)


def main(argv: Sequence[str] | None = None, run: rt.Runner = rt.default_runner) -> int:
    p = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    p.add_argument("--dump-dir", required=True)
    p.add_argument("--db", required=True)
    p.add_argument("--expected", help="JSON file {table: min rows}")
    a = p.parse_args(argv)
    expected = json.loads(Path(a.expected).read_text(encoding="utf-8")) if a.expected else {}
    try:
        fails = run_latest(Path(a.dump_dir), a.db, expected, os.environ, run)
    except rt.DrillError as e:
        print(f"error: {e}", file=sys.stderr)
        return 2
    for line in fails:
        print(f"FAIL {line}")
    print("RESTORE CHECK OK" if not fails else f"RESTORE CHECK FAILED ({len(fails)})")
    return 0 if not fails else 1


if __name__ == "__main__":
    sys.exit(main())
