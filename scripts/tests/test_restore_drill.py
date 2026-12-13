"""Unit tests for scripts/org/restore_drill.py (subprocess mocked via FakePg)."""
import sys
import tempfile
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
sys.path.insert(0, str(HERE.parent / "org"))

import restore_drill as rd  # noqa: E402
from test_restore_test import FakePg, restore_same  # noqa: E402

TABLES = {"order": (5, "aaa"), "financial_entry": (3, "bbb"), "product": (8, "ccc")}


class DrillTests(unittest.TestCase):
    def run_it(self, fake):
        with tempfile.TemporaryDirectory() as d:
            out = str(Path(d) / "r.md")
            code = rd.run_drill("ac_restore_t", None, out, env={}, run=fake)
            return code, Path(out).read_text(encoding="utf-8")

    def test_pass_when_restore_is_identical(self):
        fake = FakePg(tables=dict(TABLES))
        restore_same(fake)
        code, text = self.run_it(fake)
        self.assertEqual(code, 0)
        self.assertIn("Result: **PASS**", text)
        self.assertIn("| financial_entry | PASS |", text)
        self.assertNotIn("| product |", text)  # only order/ledger tables listed

    def test_fail_when_ledger_rows_change(self):
        fake = FakePg(tables=dict(TABLES))
        fake.after_restore_tables = dict(TABLES, financial_entry=(2, "bbb"))
        fake.after_restore_triggers = dict(fake.triggers)
        code, text = self.run_it(fake)
        self.assertEqual(code, 1)
        self.assertIn("| financial_entry | FAIL | rows 3->2", text)

    def test_refuses_non_sandbox_database_without_touching_it(self):
        fake = FakePg()
        with tempfile.TemporaryDirectory() as d:
            code = rd.run_drill("autocommerce", None, str(Path(d) / "r.md"), env={}, run=fake)
        self.assertEqual(code, 1)
        self.assertFalse(any(c[0] in ("dropdb", "pg_dump") for c in fake.calls))


if __name__ == "__main__":
    unittest.main()
