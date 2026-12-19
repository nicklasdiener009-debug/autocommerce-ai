import json
import os
import subprocess
import sys
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from unittest.mock import patch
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

    def test_review_numbers_from_explicit_ids_and_both_report_names(self):
        rows = [
            {"ev": "REV", "ir": "IR-007a", "ref": "IR-W2-8.md", "rep": "reviews/IR-W2-9b.md"},
            {"ev": "REV", "ref": "archive/w2/IR-W2-10c-review.md"},
            {"ev": "REV", "rep": r"reviews\IR-W2-11-final.md"},
            {"ev": "REV", "ir": "IR-12"},
            {"ev": "REV", "ir": "unknown", "rep": "IR-W2-13.md"},
        ]
        Path(self.ledger).write_text("".join(json.dumps(row) + "\n" for row in rows))
        self.assertEqual(next_ir.used_numbers(self.reviews, self.ledger), set(range(7, 14)))
        self.assertEqual(self.cli(), 14)
        self.assertEqual(os.listdir(self.reviews), [])

    def test_only_exact_review_basenames_and_number_formats_count(self):
        rows = [{"ev": "DONE", "ref": "IR-W2-900.md", "rep": "IR-W2-901.md"}]
        for name in (
            None, 95, ["IR-W2-90.md"], "IR-W2-91.md/summary.md", "IR-W2-92.md/",
            "other-IR-W2-93.md", "IR-W2-94.md.tmp", "IR-W2-95ab.md", "IR-W2-96",
            "IR-W1-97.md", "IR-98.md", "IR-W2-99.md\n", "IR-W2-100-\x00.md",
        ):
            rows.append({"ev": "REV", "ref": name, "rep": name})
        for ir in ("IR-W1-11", "fooIR-12", "IR-13.md", "IR-14ab", "IR-15-extra", "IR-１６"):
            rows.append({"ev": "REV", "ir": ir})
        Path(self.ledger).write_text("".join(json.dumps(row) + "\n" for row in rows))
        self.assertEqual(next_ir.used_numbers(self.reviews, self.ledger), set())

    def test_claim_never_hands_out_the_same_number_twice(self):
        self.touch("IR-W2-10.md")
        got = [next_ir.claim(self.reviews, self.ledger) for _ in range(3)]
        self.assertEqual(got, [11, 12, 13])
        self.assertTrue(Path(self.reviews, "IR-W2-13.md").exists())

    def test_claim_skips_a_number_taken_between_read_and_create(self):
        self.touch("IR-W2-5.md")
        with patch.object(next_ir, "next_free", return_value=5):
            self.assertEqual(next_ir.claim(self.reviews, self.ledger), 6)
        self.assertEqual(Path(self.reviews, "IR-W2-5.md").read_text(), "x")

    def test_collision_refreshes_high_water_mark(self):
        self.touch("IR-W2-2.md")
        self.touch("IR-W2-3b.md")
        with patch.object(next_ir, "next_free", side_effect=[2, 4]):
            self.assertEqual(next_ir.claim(self.reviews, self.ledger), 4)
        self.assertFalse(Path(self.reviews, "IR-W2-3.md").exists())

    def test_exhausted_claim_does_not_replace_existing_files(self):
        for n in (1, 2):
            self.touch(f"IR-W2-{n}.md")
        with patch.object(next_ir, "next_free", return_value=1):
            with self.assertRaisesRegex(SystemExit, "could not claim"):
                next_ir.claim(self.reviews, self.ledger, tries=2)
        self.assertEqual([p.read_text() for p in Path(self.reviews).iterdir()], ["x", "x"])

    def test_broken_rows_and_invalid_ids_do_not_hide_later_valid_numbers(self):
        for name in ("IR-W2-7b-recheck.md", "IR-W2-100.5.md", "IR-W2-88ab.md", "IR-W2-99.md.tmp"):
            self.touch(name)
        rows = [None, [], 100, {"ir": 8}, {"ir": "IR-W2-009b"}]
        for ir in (False, None, [100], -2, 35.5, "11\n", "99aa", "３４", "2" * 5000):
            rows.append({"ir": ir})
        data = b'\xff\n{bad json\n' + b"\n".join(json.dumps(row).encode() for row in rows)
        Path(self.ledger).write_bytes(data + b'\n{"ir":"10"}\n{"ir":')
        self.assertEqual(next_ir.used_numbers(self.reviews, self.ledger), {7, 8, 9, 10})

    def cli(self, *args):
        result = subprocess.run(
            [sys.executable, "-B", str(ROOT / "scripts/org/next_ir.py"),
             "--reviews", self.reviews, *args],
            env={**os.environ, "AC_LEDGER": self.ledger},
            capture_output=True, text=True, timeout=15, check=True,
        )
        self.assertEqual(result.stderr, "")
        return int(result.stdout)

    def test_default_cli_is_read_only_even_when_paths_are_missing(self):
        os.rmdir(self.reviews)
        self.assertEqual(self.cli(), 1)
        self.assertEqual(os.listdir(self.tmp.name), [])

    def test_explicit_ledger_overrides_environment_without_writes(self):
        self.touch("IR-W2-7.md")
        other = Path(self.tmp.name, "other.jsonl")
        other.write_text('{"ir": 20}\n')
        Path(self.ledger).write_text('{"ir": 12}\n')
        self.assertEqual(self.cli(), 13)
        self.assertEqual(self.cli("--ledger", str(other)), 21)
        self.assertEqual(os.listdir(self.reviews), ["IR-W2-7.md"])
        self.assertEqual(other.read_text(), '{"ir": 20}\n')
        self.assertEqual(Path(self.ledger).read_text(), '{"ir": 12}\n')

    def test_abbreviated_flag_cannot_create_review(self):
        with self.assertRaises(subprocess.CalledProcessError) as error:
            self.cli("--c")
        self.assertEqual(error.exception.returncode, 2)
        self.assertEqual(os.listdir(self.reviews), [])

    def test_cli_creates_missing_reviews_only_on_claim(self):
        os.rmdir(self.reviews)
        self.assertEqual(self.cli("--claim"), 1)
        self.assertTrue(Path(self.reviews, "IR-W2-1.md").is_file())
        self.assertFalse(Path(self.ledger).exists())

    def test_parallel_processes_claim_distinct_files_without_clobbering(self):
        self.touch("IR-W2-7.md")
        Path(self.ledger).write_text('{"ev":"REV","ir":"IR-8","rep":"nested/IR-W2-10b-check.md"}\n')
        with ThreadPoolExecutor(max_workers=8) as pool:
            numbers = list(pool.map(lambda _: self.cli("--claim"), range(8)))
        self.assertEqual(sorted(numbers), list(range(11, 19)))
        for number in numbers:
            self.assertEqual(
                Path(self.reviews, f"IR-W2-{number}.md").read_text(),
                f"# IR-W2-{number} (claimed, review in progress)\n",
            )
        self.assertEqual(Path(self.reviews, "IR-W2-7.md").read_text(), "x")
        self.assertEqual(Path(self.ledger).read_text(), '{"ev":"REV","ir":"IR-8","rep":"nested/IR-W2-10b-check.md"}\n')


if __name__ == "__main__":
    unittest.main()
