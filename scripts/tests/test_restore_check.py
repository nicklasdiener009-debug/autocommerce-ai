"""Unit tests for scripts/ops/restore_check.py (fixtures only, no database)."""

import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "ops"))

import restore_check as rc  # noqa: E402
import restore_test as rt  # noqa: E402


def fp(order_rows=3, seq="3"):
    return {
        "tables": {"order": {"rows": order_rows, "md5": "x"}, "product": {"rows": 8, "md5": "y"}},
        "sequences": {rc.ORDER_SEQ: seq} if seq is not None else {},
    }


class CheckRestored(unittest.TestCase):
    def test_ok(self):
        self.assertEqual(rc.check_restored(fp(), [1, 2, 3], {"order": 3, "product": 8}), [])

    def test_row_count_below_backup(self):
        out = rc.check_restored(fp(order_rows=2), [1, 2], {"order": 3})
        self.assertEqual(out, ["table order: 2 rows, backup recorded 3"])

    def test_missing_table(self):
        self.assertIn("table supplier_order missing after restore", rc.check_restored(fp(), [1], {"supplier_order": 1}))

    def test_sequence_behind_would_reuse_number(self):
        out = rc.check_restored(fp(seq="2"), [1, 2, 3])
        self.assertTrue(any("below highest display_id 3" in x for x in out))

    def test_sequence_null_or_missing(self):
        self.assertTrue(rc.check_restored(fp(seq="null"), [1]))
        self.assertIn(f"sequence {rc.ORDER_SEQ} missing", rc.check_restored(fp(seq=None), [1]))

    def test_gap_and_duplicate(self):
        self.assertTrue(any("gap: [2]" in x for x in rc.check_restored(fp(), [1, 3])))
        self.assertIn("order display_id has duplicates", rc.check_restored(fp(), [1, 1, 2, 3]))

    def test_no_orders_is_fine(self):
        self.assertEqual(rc.check_restored(fp(order_rows=0, seq=None), []), [])


class LatestDump(unittest.TestCase):
    def test_picks_newest_and_errors_when_empty(self):
        with tempfile.TemporaryDirectory() as t:
            d = Path(t)
            with self.assertRaises(rt.DrillError):
                rc.latest_dump(d)
            (d / "a.dump").write_text("1")
            (d / "b.dump").write_text("2")
            import os

            os.utime(d / "a.dump", (1, 1))
            self.assertEqual(rc.latest_dump(d).name, "b.dump")


class Guards(unittest.TestCase):
    def test_refuses_non_sandbox_db_before_running_anything(self):
        calls = []

        def run(cmd):
            calls.append(cmd)
            return subprocess.CompletedProcess([], 0, "", "")

        with tempfile.TemporaryDirectory() as t:
            (Path(t) / "a.dump").write_text("1")
            with self.assertRaises(rt.DrillError):
                rc.run_latest(Path(t), "autocommerce", {}, {}, run)
        self.assertEqual(calls, [])


if __name__ == "__main__":
    unittest.main()
