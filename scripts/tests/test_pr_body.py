import importlib.util
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / "scripts/org/pr_body.py"
spec = importlib.util.spec_from_file_location("pr_body", SCRIPT)
pb = importlib.util.module_from_spec(spec)
spec.loader.exec_module(pb)

EVENTS = [
    {"id": "B1", "ev": "DONE", "sha": "aaa", "br": "task/B1", "gates": "unit:ok", "rep": "reports/B1.md"},
    {"id": "B1", "ev": "DONE", "sha": "bbb", "br": "task/B1", "gates": "unit:ok,tsc:ok", "rep": "reports/B1.md"},
    {"id": "B1", "ev": "REV", "ir": "7", "sha": "bbb", "v": "ACCEPT", "h": "0", "m": "1", "l": "2", "ref": "reviews/IR-7.md"},
    {"id": "B2", "ev": "DONE", "sha": "ccc", "br": "task/B2", "gates": "unit:ok", "ref": "reports/B2.md"},
    {"id": "B3", "ev": "FAIL", "why": "ci red"},
]
GROUPS = {"g": {"title": "Group", "briefs": ["B1", "B2", "B3", "B4"], "owner_todos": ["do x"], "conflicts": ["file y"]}}
ATTR = pb.attribution("nckibtw", "Owner Name", "https://example.test/thread")


class PrBodyTest(unittest.TestCase):
    def body(self, attrib=ATTR, events=EVENTS):
        return pb.build("g", GROUPS, events, attrib)

    def test_attribution_is_first_two_lines(self):
        lines = self.body().splitlines()
        self.assertEqual(lines[0], '<!-- claude-projects-attribution: {"github_login": "nckibtw"} -->')
        self.assertEqual(lines[1], "_Requested by **Owner Name** · [project thread](https://example.test/thread)_")

    def test_uses_latest_done_and_lists_reviews(self):
        b = self.body()
        self.assertIn("| B1 | task/B1 | bbb | unit:ok,tsc:ok | reports/B1.md |", b)
        self.assertNotIn("| aaa |", b)
        self.assertIn("IR-W2-7 ACCEPT (H0/M1/L2 at bbb) [reviews/IR-7.md]", b)
        self.assertIn("| B2 | task/B2 | ccc | unit:ok | reports/B2.md |", b)

    def test_flags_missing_unreviewed_failed_and_open_findings(self):
        b = self.body()
        self.assertIn("B2: **no review on file**", b)
        self.assertIn("Briefs without a DONE entry (not ready): B3, B4.", b)
        self.assertIn("Last event is FAIL: B3.", b)
        self.assertIn("Open High/Medium findings: B1 H0/M1", b)

    def test_owner_todos_conflicts_and_template_headings(self):
        b = self.body()
        for h in ("## Summary", "## Task / prompt", "## Evidence", "## Risk and rollback", "## Owner approval needed?"):
            self.assertIn(h, b)
        self.assertIn("- do x", b)
        self.assertIn("- file y", b)
        self.assertIn("Rollback: revert the merge commit", b)

    def test_headings_match_the_repo_pr_template(self):
        template = (ROOT / ".github/pull_request_template.md").read_text()
        body = self.body()
        for h in ("## Summary", "## Task / prompt", "## Evidence", "## Risk and rollback", "## Owner approval needed?"):
            self.assertIn(h, template)
            self.assertIn(h, body)

    def test_duplicate_and_partial_reviews_merge_and_the_latest_decides(self):
        ev = [
            {"id": "B1", "ev": "DONE", "sha": "s2", "br": "b"},
            {"id": "B1", "ev": "REV", "ir": "5", "sha": "s1", "v": "ACCEPT", "h": "0", "m": "1", "l": "0"},
            {"id": "B1", "ev": "REV", "ir": "6", "sha": "s2", "v": "ACCEPT", "h": "0", "m": "0", "l": "1", "ref": "r6.md"},
            {"id": "B1", "ev": "REV", "ir": "6", "sha": "s2", "v": "ACCEPT"},
            {"id": "B2", "ev": "REV", "ir": "9", "v": "ACCEPT_WITH_M"},
        ]
        b = pb.build("g", GROUPS, ev, None)
        self.assertEqual(b.count("IR-W2-6"), 1)
        self.assertIn("IR-W2-5 ACCEPT", b)
        self.assertNotIn("Open High/Medium findings: B1", b)  # fixed by the later review
        self.assertIn("Open High/Medium findings: B2", b)  # ACCEPT_WITH_M counts as open

    def test_empty_ledger_is_all_not_ready(self):
        b = pb.build("g", GROUPS, [], None)
        self.assertFalse(b.startswith("<!--"))
        self.assertIn("Briefs without a DONE entry (not ready): B1, B2, B3, B4.", b)

    def test_ledger_reader_skips_bad_lines(self):
        with tempfile.TemporaryDirectory() as d:
            p = Path(d) / "l.jsonl"
            p.write_text('{"id":"B1","ev":"DONE"}\nnot json\n[1]\n{"ev":"x"}\n')
            self.assertEqual(len(pb.read_ledger(p)), 1)
            self.assertEqual(pb.read_ledger(Path(d) / "missing"), [])

    def test_repo_groups_file_has_the_seven_groups(self):
        groups = pb.load_groups()
        self.assertEqual(
            sorted(groups), sorted(["docs", "payments", "order-ops", "finance", "security", "jobs-gdpr", "storefront"])
        )
        for g in groups.values():
            self.assertTrue(g["briefs"] and g["title"])

    def run_cli(self, *args):
        return subprocess.run([sys.executable, str(SCRIPT), *args], capture_output=True, text=True)

    def test_cli(self):
        with tempfile.TemporaryDirectory() as d:
            led = Path(d) / "l.jsonl"
            led.write_text("\n".join(json.dumps(e) for e in EVENTS) + "\n")
            ok = self.run_cli("payments", "--ledger", str(led), "--login", "u", "--name", "N", "--thread-url", "https://t")
            self.assertEqual(ok.returncode, 0, ok.stderr)
            self.assertTrue(ok.stdout.startswith("<!-- claude-projects-attribution"))
            self.assertEqual(self.run_cli("payments", "--ledger", str(led)).returncode, 2)  # attribution refused
            self.assertEqual(self.run_cli("nope", "--no-attribution").returncode, 2)
            self.assertEqual(self.run_cli("docs", "--ledger", str(led), "--no-attribution").returncode, 0)
        self.assertIn("storefront", self.run_cli("--list").stdout)


if __name__ == "__main__":
    unittest.main()
