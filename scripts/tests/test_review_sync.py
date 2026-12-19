"""Cross-check review allocation, ledger status and release drafts on isolated files."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

ORG = Path(__file__).resolve().parents[1] / "org"
BRIEF = "B1-08"
SHA = "1234567890abcdef" * 2 + "12345678"


class ReviewSyncTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.ledger = self.root / "ledger.jsonl"
        self.reviews = self.root / "reviews"
        self.reports = self.root / "reports"
        self.notes = self.root / "notes.md"
        self.reviews.mkdir()
        self.reports.mkdir()
        self.ledger.touch()

    def cli(self, script, *args):
        return subprocess.run(
            [sys.executable, "-B", str(ORG / script), *args],
            env={**os.environ, "AC_LEDGER": str(self.ledger)},
            cwd=self.root, capture_output=True, text=True, timeout=15, check=True,
        ).stdout.strip()

    def next_number(self, *args):
        return int(self.cli("next_ir.py", "--reviews", str(self.reviews), *args))

    def draft(self):
        self.cli("release_notes.py", "--reports", str(self.reports), "--out", str(self.notes))
        return self.notes.read_text(encoding="utf-8")

    def test_missing_review_files_still_reserve_their_numbers(self):
        done = dict(ev="DONE", id=BRIEF, sha=SHA, next="review")
        for fields, label in [
            ({"ir": 8}, "IR-8"),
            ({"ir": "IR-W2-8"}, "IR-8"),
            ({"ir": "IR-W2-8b"}, "IR-8b"),
            ({"ref": "archive/reviews/IR-W2-8.md"}, "IR-8"),
            ({"rep": "archive/reviews/IR-W2-8b-recheck.md"}, "IR-8b"),
            ({"ref": "archive/reviews/IR-W2-8-recheck.md"}, "IR-8"),
            ({"rep": "archive/reviews/IR-W2-8b.md"}, "IR-8b"),
        ]:
            rev = dict(ev="REV", id=BRIEF, sha=SHA, v="ACCEPT", **fields)
            data = "".join(json.dumps(row) + "\n" for row in (done, rev))
            self.ledger.write_text(data, encoding="utf-8")
            with self.subTest(fields=fields, tool="allocation"):
                self.assertEqual(self.next_number(), 9)
            with self.subTest(fields=fields, tool="status"):
                self.assertIn(f"{label} ACCEPT", self.cli("ledger.py", "status"))
            with self.subTest(fields=fields, tool="draft"):
                draft = self.draft()
                self.assertIn(f"accepted ({label} ACCEPT)", draft)
                self.assertIn(f"- {label} {BRIEF} ", draft)
            self.assertEqual(self.ledger.read_text(encoding="utf-8"), data)
            self.assertEqual(list(self.reviews.iterdir()), [])

    def test_claim_accept_then_reopen_same_commit(self):
        self.assertEqual(self.next_number("--claim"), 1)
        first = self.reviews / "IR-W2-1.md"
        original = first.read_bytes()
        self.cli("ledger.py", "append", "DONE", BRIEF, f"sha={SHA}", "next=review")
        self.assertIn("review-open", self.cli("ledger.py", "status", "--open"))
        self.cli("ledger.py", "append", "REV", BRIEF, f"sha={SHA}", "ir=1", "v=ACCEPT")
        self.assertIn("IR-1 ACCEPT", self.cli("ledger.py", "status"))
        self.assertIn(BRIEF, self.draft().split("## Awaiting review or fixes")[0])

        self.assertEqual(self.next_number("--claim"), 2)
        reversal = dict(ev="REV", id=BRIEF, sha=SHA, v="REQUEST_CHANGES",
                        rep="reviews/IR-W2-2b-followup.md", note="one\u2028two")
        with self.ledger.open("a", encoding="utf-8") as stream:
            stream.write(json.dumps(reversal, ensure_ascii=False) + "\n")
        status = self.cli("ledger.py", "status", "--open")
        self.assertIn("fixes-open", status)
        self.assertIn("IR-2b REQUEST_CHANGES", status)
        accepted, remaining = self.draft().split("## Awaiting review or fixes")
        pending = remaining.split("## Reviews (history)")[0]
        self.assertNotIn(BRIEF, accepted)
        self.assertIn(f"{BRIEF} `{SHA[:8]}` fixes-open (IR-2b REQUEST_CHANGES)", pending)
        self.assertNotIn("IR-1 ACCEPT", pending)
        self.assertEqual(self.next_number("--claim"), 3)
        self.assertEqual(first.read_bytes(), original)
        self.assertEqual({p.name for p in self.reviews.iterdir()},
                         {f"IR-W2-{n}.md" for n in (1, 2, 3)})


if __name__ == "__main__":
    unittest.main()
