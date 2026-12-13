"""B136-08: chaos drill report table (the run itself needs the local stack)."""
import importlib.util
import json
import pathlib
import tempfile
import unittest
from contextlib import redirect_stdout
from io import StringIO

ORG = pathlib.Path(__file__).resolve().parents[1] / "org"
spec = importlib.util.spec_from_file_location("chaos_drill", ORG / "chaos_drill.py")
drill = importlib.util.module_from_spec(spec)
spec.loader.exec_module(drill)

GOOD = {
    "id": "C1-checkout",
    "crash_point": "kill -9 | mid start",
    "recovery": "restart",
    "seconds": 60,
    "checks": [{"name": "one order per cart", "ok": True}],
    "notes": ["retries until 200: 409:checkout_busy,200"],
}
BAD = {
    "id": "C2-webhook",
    "crash_point": "kill -9",
    "recovery": "restart",
    "seconds": 9,
    "checks": [
        {"name": "one order per cart", "ok": True},
        {"name": "webhook not lost", "ok": False, "detail": "no order"},
    ],
    "notes": [],
}


class Render(unittest.TestCase):
    def test_pass_row_and_notes(self):
        out = drill.render({"scenarios": [GOOD]})
        self.assertIn("| C1-checkout | PASS | 1/1 | 60 |", out)
        self.assertIn("kill -9 / mid start", out)  # pipes never break the table
        self.assertIn("Notes:", out)
        self.assertNotIn("Failed checks", out)

    def test_fail_row_lists_failed_checks(self):
        out = drill.render({"scenarios": [GOOD, BAD]})
        self.assertIn("| C2-webhook | FAIL | 1/2 |", out)
        self.assertIn("- C2-webhook: webhook not lost (no order)", out)

    def test_all_pass(self):
        self.assertTrue(drill.all_pass({"scenarios": [GOOD]}))
        self.assertFalse(drill.all_pass({"scenarios": [GOOD, BAD]}))
        self.assertFalse(drill.all_pass({"scenarios": []}))
        self.assertFalse(drill.all_pass({"scenarios": [dict(GOOD, checks=[])]}))


class Main(unittest.TestCase):
    def run_report(self, report):
        with tempfile.NamedTemporaryFile("w", suffix=".json", delete=False) as fh:
            json.dump(report, fh)
        buf = StringIO()
        with redirect_stdout(buf):
            code = drill.main(["--report", fh.name])
        return code, buf.getvalue()

    def test_exit_codes(self):
        self.assertEqual(self.run_report({"scenarios": [GOOD]})[0], 0)
        code, out = self.run_report({"scenarios": [BAD]})
        self.assertEqual(code, 1)
        self.assertIn("DRILL FAIL", out)

    def test_missing_report_fails(self):
        buf = StringIO()
        with redirect_stdout(buf):
            code = drill.main(["--report", "/nonexistent/ac-chaos.json"])
        self.assertEqual(code, 1)
        self.assertIn("no readable report", buf.getvalue())


if __name__ == "__main__":
    unittest.main()
