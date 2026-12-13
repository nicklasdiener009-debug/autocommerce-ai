import json
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts/org"))
import ledger  # noqa: E402
import release_notes  # noqa: E402

EVENTS = [
    {"t": "2026-12-13T00:00Z", "id": "B1-01", "ev": "DONE", "sha": "aaaa1111", "br": "task/B1-01", "next": "review:opus", "ref": "reports-0915/B1-01.md"},
    {"t": "2026-12-13T00:01Z", "id": "B1-02", "ev": "REV", "ir": "7", "sha": "aaaa1111", "v": "CHANGES", "h": "1", "m": "0", "l": "2"},
    {"t": "2026-12-13T00:02Z", "id": "B1-03-fix", "ev": "DONE", "sha": "bbbb2222", "br": "task/B1-01", "next": "review:delta"},
    {"t": "2026-12-13T00:03Z", "id": "B1-01", "ev": "REV", "ir": "8", "sha": "bbbb2222", "v": "ACCEPT", "h": "0", "m": "0", "l": "1"},
    {"t": "2026-12-13T00:04Z", "id": "B1-04", "ev": "DONE", "sha": "cccc3333", "br": "task/B1-04", "next": "review:opus"},
    {"t": "2026-12-13T00:05Z", "id": "B1-05", "ev": "DONE", "sha": "dddd4444", "br": "task/B1-05"},
    {"t": "2026-12-13T00:06Z", "id": "B1-06", "ev": "FAIL", "why": "tests red", "need": "lead"},
    {"t": "2026-12-13T00:07Z", "id": "B1-07", "ev": "DEC", "pick": "dropped", "why": "duplicate"},
    {"t": "2026-12-13T00:08Z", "id": "B1-08", "ev": "DONE", "sha": "eeee5555", "br": "task/B1-08", "ref": "reports-0915/B1-08.md"},
    {"t": "2026-12-13T00:09Z", "id": "B1-08", "ev": "REV", "ir": "9", "sha": "eeee5555", "v": "ACCEPT_WITH_FIXES", "h": "0", "m": "2", "l": "0"},
    {"t": "2026-12-13T00:10Z", "id": "B1-09", "ev": "DONE", "sha": "ffff6666", "br": "task/B1-09"},
    {"t": "2026-12-13T00:11Z", "id": "B1-09", "ev": "DEC", "pick": "superseded", "why": "by B1-10"},
    {"t": "2026-12-13T00:12Z", "id": "X", "ev": "DEC", "pick": "margin-floor-20", "why": "owner chose"},
]


class LedgerToolsTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        d = Path(self.tmp.name)
        self.file = d / "ledger.jsonl"
        self.file.write_text("\n".join(json.dumps(e) for e in EVENTS) + "\nnot json\n\n")
        (d / "reports-0915").mkdir()
        (d / "reports-0915/B1-01.md").write_text("# B1-01 checkout fix\nBranch task/B1-01\nOwner to-do: set ORDER_LINK_SECRET; mail ops@example.com sk_" + "live_" + "abcdefghij\n")
        (d / "reports-0915/B1-08.md").write_text("Branch task/B1-08 @ eeee5555\nAdds the order export.\nOwner to-do at go-live: none required.\n")
        self.dir = d

    def tearDown(self):
        self.tmp.cleanup()

    def states(self):
        return {r["id"]: r["state"] for r in ledger.status(ledger.load(self.file))}

    def test_states(self):
        self.assertEqual(self.states(), {
            "B1-01": "accepted",      # fix round on its branch, accepted on the fix sha
            "B1-04": "review-open",   # asked for review, none yet
            "B1-05": "done",
            "B1-06": "FAIL",
            "B1-07": "dropped",
            "B1-08": "fixes-open",    # ACCEPT_WITH_FIXES on the head
            "B1-09": "superseded",
        })

    def test_fix_round_moves_done_sha_and_review_brief_rev_lands_on_target(self):
        rows = {r["id"]: r for r in ledger.status(ledger.load(self.file))}
        self.assertEqual(rows["B1-01"]["done"]["sha"], "bbbb2222")
        self.assertNotIn("B1-02", rows)   # its REV filed under B1-01 by sha
        self.assertNotIn("B1-03", rows)   # fix round folded into B1-01

    def test_open_filter_and_table(self):
        rows = [r for r in ledger.status(ledger.load(self.file)) if ledger.is_open(r)]
        self.assertEqual([r["id"] for r in rows], ["B1-04", "B1-06", "B1-08"])
        t = ledger.table(rows)
        self.assertIn("IR-9 ACCEPT_WITH_FIXES 0/2/0", t)
        self.assertIn("tests red", t)

    def test_cli_status(self):
        import io
        from contextlib import redirect_stdout
        buf = io.StringIO()
        with redirect_stdout(buf):
            self.assertEqual(ledger.main(["status", "--file", str(self.file), "--open"]), 0)
        self.assertIn("FAIL=1 fixes-open=1 review-open=1", buf.getvalue())

    def test_release_notes(self):
        out = self.dir / "notes.md"
        release_notes.main(["--ledger", str(self.file), "--reports", str(self.dir), "--out", str(out)])
        text = out.read_text()
        self.assertIn("- B1-01 `bbbb2222` accepted (IR-8 ACCEPT): checkout fix", text)
        self.assertIn("Adds the order export.", text)          # boilerplate Branch line skipped
        self.assertNotIn("B1-07", text.split("## Reviews")[0])  # dropped not shipped
        self.assertNotIn("B1-06", text.split("## Reviews")[0])  # failed not shipped
        self.assertIn("- IR-7 B1-02 `aaaa1111` CHANGES H1 M0 L2", text)
        self.assertIn("- X = margin-floor-20: owner chose", text)
        todos = text.split("## Owner to-dos")[1]
        self.assertIn("set ORDER_LINK_SECRET", todos)
        self.assertNotIn("none required", todos)
        self.assertNotIn("@example.com", text)
        self.assertNotIn("abcdefghij", text)

    def test_since_filter(self):
        text = release_notes.build(ledger.load(self.file), self.dir, since="2026-12-13T00:10Z")
        self.assertNotIn("B1-01", text)
        self.assertIn("margin-floor-20", text)


if __name__ == "__main__":
    unittest.main()
