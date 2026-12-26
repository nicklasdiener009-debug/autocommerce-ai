import json
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "org"))
import progress_regen as pr  # noqa: E402

BASE = {
    "date": "2026-12-19",
    "main": "abc12345",
    "rows": [
        {"id": "P009-01", "old": "VERIFIED", "new": "VERIFIED", "evidence": "x"},
        {"id": "P009-24", "old": "NOT STARTED", "new": "IN PROGRESS", "evidence": "draft"},
        {"id": "P012-06", "old": "IMPLEMENTED", "new": "IMPLEMENTED", "evidence": "y"},
        {"id": "RST-A01", "old": "VERIFIED", "new": "VERIFIED", "evidence": "z"},
    ],
}


def write(path, text):
    Path(path).write_text(text)


class ProgressRegen(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())

    def ledger(self, *events, extra=""):
        p = self.tmp / "ledger.jsonl"
        write(p, "\n".join(json.dumps(e) for e in events) + "\n" + extra)
        return p

    def test_latest_row_event_wins_and_fail_maps_to_revision(self):
        p = self.ledger(
            {"ev": "ROW", "id": "P012-06", "v": "FAIL", "why": "gap"},
            {"ev": "DONE", "id": "P012-06"},
            {"ev": "ROW", "id": "P012-06", "v": "VERIFIED", "rep": "r.md"},
        )
        rows, warn = pr.read_ledger_rows(p)
        self.assertEqual(rows["P012-06"][0], "VERIFIED")
        self.assertEqual(warn, [])
        p = self.ledger({"ev": "ROW", "id": "P012-06", "v": "FAIL", "why": "gap"})
        self.assertEqual(pr.read_ledger_rows(p)[0]["P012-06"][0], "REVISION REQUIRED")

    def test_later_pass_clears_fail_and_keeps_base_status(self):
        # Real ledger 19 Dec: FINAL-03 FAIL at 14:43Z, PASS after fix at 15:14Z.
        p = self.ledger(
            {"ev": "ROW", "id": "P012-06", "v": "FAIL", "why": "gap", "rep": "r.md"},
            {"ev": "ROW", "id": "P012-06", "v": "PASS", "why": "fixed-c471983a"},
            {"ev": "ROW", "id": "P009-24", "v": "PASS", "why": "reviewed"},
        )
        lrows, warn = pr.read_ledger_rows(p)
        self.assertEqual(warn, [])
        rows, unknown = pr.regenerate(BASE, lrows, {})
        by = {r["id"]: r for r in rows}
        self.assertEqual(by["P012-06"]["new"], "IMPLEMENTED")
        self.assertIn("PASS: fixed-c471983a", by["P012-06"]["evidence"])
        # PASS never raises a row: P009-24 stays IN PROGRESS.
        self.assertEqual(by["P009-24"]["new"], "IN PROGRESS")
        self.assertEqual(unknown, [])
        # A FAIL after a PASS wins again.
        p = self.ledger(
            {"ev": "ROW", "id": "P012-06", "v": "PASS"},
            {"ev": "ROW", "id": "P012-06", "v": "FAIL", "why": "regressed"},
        )
        self.assertEqual(pr.read_ledger_rows(p)[0]["P012-06"][0], "REVISION REQUIRED")

    def test_bad_lines_and_unknown_verdicts_warn_not_crash(self):
        p = self.ledger({"ev": "ROW", "id": "P012-06", "v": "MAYBE"}, extra="not json\n")
        rows, warn = pr.read_ledger_rows(p)
        self.assertEqual(rows, {})
        self.assertEqual(len(warn), 2)
        self.assertEqual(pr.read_ledger_rows(self.tmp / "none")[0], {})

    def test_stage_report_lifts_to_implemented_never_verified_or_lower(self):
        reports = self.tmp / "r"
        reports.mkdir()
        write(reports / "stage-report-009.md", "# Stage 009\n\nStatus: accepted in test mode 2026-12-19 (x)\n")
        write(reports / "stage-report-010.md", "# Stage 010 (DRAFT)\n\nStatus: draft, not accepted\n")
        acc = pr.accepted_stage_reports(reports)
        self.assertEqual(list(acc), ["009"])
        rows, unknown = pr.regenerate(BASE, {}, acc)
        by = {r["id"]: r for r in rows}
        self.assertEqual(by["P009-24"]["new"], "IMPLEMENTED")
        self.assertEqual(by["P009-24"]["old"], "IN PROGRESS")
        self.assertEqual(by["P009-01"]["new"], "VERIFIED")
        self.assertEqual(unknown, [])

    def test_ledger_row_beats_stage_report_and_unknown_ids_are_reported(self):
        rows, unknown = pr.regenerate(
            BASE,
            {"P009-24": ("VERIFIED", "ledger"), "P999-01": ("VERIFIED", "x")},
            {"009": "stage-report-009.md"},
        )
        self.assertEqual({r["id"]: r["new"] for r in rows}["P009-24"], "VERIFIED")
        self.assertEqual(unknown, ["P999-01"])

    def test_scores_group_by_prefix_and_live_formula(self):
        bars = dict(pr.bar_scores([{"id": r["id"], "new": r["new"]} for r in BASE["rows"]]))
        self.assertEqual(bars["PROMPT-009 orders & fulfilment"], 65)  # (100+30)/2
        self.assertEqual(bars["Restoration & org setup"], 100)
        test, live, counts = pr.totals(BASE["rows"], 10)
        self.assertAlmostEqual(test, (100 + 30 + 90 + 100) / 4)
        self.assertAlmostEqual(live, 0.85 * test + 1.5)
        self.assertEqual(counts["VERIFIED"], 2)

    def test_dry_run_writes_nothing_and_write_creates_both_files(self):
        base = self.tmp / "base.json"
        write(base, json.dumps(BASE))
        led = self.ledger({"ev": "ROW", "id": "P012-06", "v": "VERIFIED"})
        out = self.tmp / "out"
        out.mkdir()
        args = ["--base", str(base), "--ledger", str(led), "--reports", str(self.tmp / "none"), "--out", str(out), "--date", "2026-12-20"]
        self.assertEqual(pr.main(args), 0)
        self.assertEqual(list(out.iterdir()), [])
        self.assertEqual(pr.main(args + ["--write"]), 0)
        data = json.loads((out / "reconciliation-2026-12-20.json").read_text())
        self.assertEqual({r["id"]: r["new"] for r in data["rows"]}["P012-06"], "VERIFIED")
        html = (out / "index-2026-12-20.html").read_text()
        self.assertIn("20 Dec 2026", html)
        self.assertNotIn("__", html)
        self.assertIn("PROMPT-012 pricing & profit", html)


if __name__ == "__main__":
    unittest.main()
