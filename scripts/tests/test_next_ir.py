import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts/org"))
import next_ir  # noqa: E402


class NextIrTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.reviews = os.path.join(self.tmp.name, "reviews")
        self.ledger = os.path.join(self.tmp.name, "ledger.jsonl")
        os.makedirs(self.reviews)

    def tearDown(self):
        self.tmp.cleanup()

    def touch(self, name):
        Path(self.reviews, name).write_text("x")

    def test_empty_starts_at_one(self):
        self.assertEqual(next_ir.next_free(self.reviews, self.ledger), 1)

    def test_files_with_suffixes_and_letters_count(self):
        for n in ["IR-W2-01-AG-010-02.md", "IR-W2-97.md", "IR-W2-97b.md", "IR-W2-103-2c-integration.md", "SEC-W2-delta.md", "B126-02"]:
            self.touch(n)
        self.assertEqual(next_ir.used_numbers(self.reviews, self.ledger), {1, 97, 103})
        self.assertEqual(next_ir.next_free(self.reviews, self.ledger), 104)

    def test_ledger_numbers_count_even_without_a_file(self):
        self.touch("IR-W2-150.md")
        lines = [{"ev": "REV", "ir": "152"}, {"ev": "DONE"}, {"ev": "REV", "ir": "IR-W2-151"}]
        Path(self.ledger).write_text("\n".join(json.dumps(x) for x in lines) + "\nnot json\n")
        self.assertEqual(next_ir.next_free(self.reviews, self.ledger), 153)

    def test_claim_never_hands_out_the_same_number_twice(self):
        self.touch("IR-W2-10.md")
        got = [next_ir.claim(self.reviews, self.ledger) for _ in range(3)]
        self.assertEqual(got, [11, 12, 13])
        self.assertTrue(Path(self.reviews, "IR-W2-13.md").exists())

    def test_claim_skips_a_number_taken_between_read_and_create(self):
        self.touch("IR-W2-5.md")
        real = next_ir.next_free
        next_ir.next_free = lambda r, l: 5  # stale read: 5 is already a file
        try:
            self.assertEqual(next_ir.claim(self.reviews, self.ledger), 6)
        finally:
            next_ir.next_free = real

    def test_cli_prints_the_number(self):
        self.touch("IR-W2-7.md")
        r = subprocess.run([sys.executable, str(ROOT / "scripts/org/next_ir.py"), "--reviews", self.reviews, "--ledger", self.ledger], capture_output=True, text=True)
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertEqual(r.stdout.strip(), "8")


if __name__ == "__main__":
    unittest.main()
