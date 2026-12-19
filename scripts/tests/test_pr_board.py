"""Unit tests for scripts/org/pr_board.py (B172-02), recorded fixture, no network."""

import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent.parent
sys.path.insert(0, str(ROOT / "scripts" / "org"))

import json  # noqa: E402

import pr_board as pb  # noqa: E402

FIX = ROOT / "scripts" / "tests" / "fixtures"


class PrBoardTest(unittest.TestCase):
    def rows(self):
        data = json.loads((FIX / "pr_board.json").read_text())
        return {r["number"]: r for r in pb.build(data, pb.read_reviews(str(FIX / "pr_board_ledger.jsonl")))}

    def test_actions(self):
        r = self.rows()
        want = {1: "merge (D-019)", 2: "review", 3: "fix CI", 4: "restack",
                5: "fix review findings", 6: "mark ready", 7: "wait for CI", 8: "review"}
        self.assertEqual({n: r[n]["action"] for n in want}, want)

    def test_review_matches_exact_head_only(self):
        r = self.rows()
        self.assertEqual(r[1]["review"], "ACCEPT")
        self.assertEqual(r[2]["review"], "STALE")  # reviewed another sha
        self.assertEqual(r[5]["review"], "CHANGES")
        self.assertEqual(r[8]["review"], "NONE")

    def test_failing_job_names_and_render(self):
        r = self.rows()
        self.assertEqual(r[3]["failing"], ["e2e"])
        text = pb.render(list(r.values()))
        self.assertIn("red: e2e", text)
        self.assertIn("STALE (IR-2)", text)

    def test_missing_ledger_is_empty(self):
        self.assertEqual(pb.read_reviews("/nonexistent/ledger.jsonl"), [])


if __name__ == "__main__":
    unittest.main()
