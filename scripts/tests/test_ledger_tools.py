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
    {"t": "2026-12-13T00:02Z", "id": "B1-03-fix", "ev": "DONE", "sha": "bbbb2222", "br": "task/B1-01", "next": "review:delta", "ref": "reports-0915/B1-01.md"},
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

    def test_unicode_separators_in_a_reversal_do_not_hide_it(self):
        from unittest.mock import patch

        for separator in ("\u0085", "\u2028", "\u2029"):
            with self.subTest(separator=repr(separator)):
                reversal = dict(EVENTS[3], v="REQUEST_CHANGES", note="one" + separator + "two")
                events = EVENTS[:4] + [reversal]
                records = [json.dumps(e, ensure_ascii=False) for e in events]
                self.file.write_bytes("\r\n".join(records).encode("utf-8"))
                with patch.object(ledger, "path", return_value=self.file):
                    self.assertEqual(ledger.tail(1), records[-1:])
                    self.assertEqual(ledger.grep("REQUEST_CHANGES"), records[-1:])
                loaded = ledger.load(self.file)
                self.assertEqual(loaded, events)
                self.assertEqual(self.states()["B1-01"], "fixes-open")
                draft = release_notes.build(loaded, self.dir)
                accepted, pending = draft.split("## Awaiting review or fixes")
                self.assertNotIn("B1-01", accepted)
                self.assertIn("B1-01", pending)

    def test_draft_cannot_overwrite_ledger_through_an_alias(self):
        import contextlib
        import io

        original = self.file.read_bytes()
        link = self.dir / "notes.md"
        link.symlink_to(self.file)
        hardlink = self.dir / "draft.md"
        hardlink.hardlink_to(self.file)
        for out in (self.file, link, hardlink):
            with self.subTest(output=out.name), contextlib.redirect_stderr(io.StringIO()):
                with self.assertRaises(SystemExit) as failure:
                    release_notes.main(["--ledger", str(self.file), "--reports", str(self.dir),
                                        "--out", str(out)])
                self.assertEqual(failure.exception.code, 2)
                self.assertEqual(self.file.read_bytes(), original)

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
            self.assertEqual(ledger.main(["ledger.py", "status", "--file", str(self.file), "--open"]), 0)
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

    def test_latest_verdict_on_same_head_wins(self):
        rows = ledger.status(EVENTS[:4] + [dict(EVENTS[3], v="REQUEST_CHANGES")])
        self.assertEqual(rows[0]["state"], "fixes-open")
        self.assertFalse(rows[0]["accepted_done"])

    def test_old_acceptance_does_not_follow_new_head(self):
        events = EVENTS[:4] + [dict(EVENTS[2], sha="cccc3333"), EVENTS[3]]
        row, = ledger.status(events)
        self.assertIsNone(row["rev"])
        self.assertEqual(row["state"], "review-open")
        text = release_notes.build(events, self.dir).split("## Reviews")[0]
        self.assertNotIn("IR-8", text)
        self.assertIn("cccc3333", text)

    def test_unverified_reviews_cannot_accept(self):
        for sha in [None, "", "broken", 1234567, "aaaa11"]:
            with self.subTest(sha=sha):
                row, = ledger.status([EVENTS[0], dict(EVENTS[3], sha=sha)])
                self.assertFalse(row["accepted_done"])

    def test_unique_short_sha(self):
        row, = ledger.status([EVENTS[0], dict(EVENTS[3], sha="aaaa111")])
        self.assertTrue(row["accepted_done"])

    def test_ambiguous_review_prefix(self):
        rows = ledger.status([EVENTS[0], dict(EVENTS[4], sha="aaaa1112"),
                              dict(EVENTS[1], sha="aaaa111", v="ACCEPT")])
        self.assertFalse(any(r["accepted_done"] for r in rows))

    def test_full_review_hashes_disambiguate_short_done(self):
        events = [dict(EVENTS[0], sha="abcdef0")]
        events.extend(dict(EVENTS[3], sha="abcdef0" + c * 33) for c in "12")
        row, = ledger.status(events)
        self.assertFalse(row["accepted_done"])

    def test_multiple_briefs_with_identical_sha_require_target(self):
        events = [EVENTS[0], dict(EVENTS[4], sha="aaaa1111")]
        review = dict(EVENTS[1], v="ACCEPT")
        self.assertFalse(any(r["accepted_done"] for r in ledger.status(events + [review])))
        rows = ledger.status(events + [dict(review, target="B1-04")])
        self.assertEqual([r["id"] for r in rows if r["accepted_done"]], ["B1-04"])

    def test_numeric_failure_reason(self):
        self.assertIn("456", ledger.table(ledger.status([dict(EVENTS[6], why=456)])))

    def test_report_lookup_stays_inside_root(self):
        root = self.dir / "reports-0915"
        outside = self.dir / "outside.md"
        outside.write_text("# outside report")
        (root / "link.md").symlink_to(outside)
        for ref in ["../outside.md", str(outside), "link.md", "bad\x00name"]:
            with self.subTest(ref=ref):
                text = release_notes.build([dict(EVENTS[0], ref=ref)], root)
                self.assertNotIn("outside report", text)

    def test_pending_changes_separated_from_accepted(self):
        text = release_notes.build(EVENTS, self.dir)
        accepted, pending = text.split("## Awaiting review or fixes")
        self.assertIn("B1-01", accepted)
        self.assertNotIn("B1-08", accepted)
        self.assertIn("B1-08", pending)
        self.assertNotIn("Shipped", text)

    def test_fix_alias_review_reopens_original_brief(self):
        for fields in [{"target": "B1-03-fix"}, {"id": "B1-03-fix"}]:
            with self.subTest(fields=fields):
                review = dict(EVENTS[3], v="REQUEST_CHANGES", **fields)
                row, = ledger.status(EVENTS[:4] + [review])
                self.assertEqual(row["id"], "B1-01")
                self.assertEqual(row["state"], "fixes-open")
                self.assertFalse(row["accepted_done"])

    def test_since_preserves_earlier_sha_ambiguity(self):
        events = [dict(EVENTS[0], sha="abcdef01"),
                  dict(EVENTS[2], sha="abcdef0", br="task/B1-03"),
                  dict(EVENTS[3], sha="abcdef02")]
        text = release_notes.build(events, self.dir, since=events[1]["t"])
        self.assertNotIn("B1-03", text.split("## Awaiting")[0])
        self.assertIn("B1-03 `abcdef0` review-open", text)

    def test_since_preserves_earlier_branch_owner(self):
        text = release_notes.build(EVENTS[:4], self.dir, since=EVENTS[3]["t"])
        self.assertIn("B1-01 `bbbb2222` accepted", text)
        self.assertNotIn("B1-03", text)

    def test_previous_head_report_not_used_for_fix(self):
        text = release_notes.build([EVENTS[0], dict(EVENTS[2], ref="")], self.dir)
        self.assertNotIn("checkout fix", text)
        self.assertNotIn("ORDER_LINK_SECRET", text)

    def test_latest_valid_report_for_same_commit(self):
        events = [EVENTS[0], dict(EVENTS[0], ref="reports-0915/B1-08.md"),
                  dict(EVENTS[0], ref="missing.md"), dict(EVENTS[0], ref="")]
        text = release_notes.build(events, self.dir)
        self.assertIn("Adds the order export.", text)
        self.assertNotIn("checkout fix", text)

    def test_redact_webhook_secret_and_uppercase_email(self):
        value = "whsec_" + "abcdefghij"
        text = release_notes.build([dict(EVENTS[-1], why=value + " OPS@EXAMPLE.COM")], self.dir)
        self.assertNotIn(value, text)
        self.assertNotIn("OPS@EXAMPLE.COM", text)
        self.assertIn("[redacted] [redacted]", text)

    def review_outputs(self, fields):
        review = dict(EVENTS[3])
        del review["ir"]
        review.update(fields)
        events = [EVENTS[0], EVENTS[2], review]
        return ledger.table(ledger.status(events)), release_notes.build(events, self.dir)

    def test_normalized_review_tags(self):
        for fields, tag in [
            ({"ir": 8}, "IR-8"),
            ({"ir": "0008"}, "IR-8"),
            ({"ir": "IR-008"}, "IR-8"),
            ({"ir": "IR-W2-008b"}, "IR-8b"),
            ({"ref": "reports/IR-W2-008b-fix.md"}, "IR-8b"),
            ({"ir": "bad", "rep": "IR-W2-8.md"}, "IR-8"),
            ({"ref": "other.md", "rep": "reviews/IR-W2-8b.md"}, "IR-8b"),
            ({"ir": "008b", "ref": "IR-W2-8b.md", "rep": "IR-W2-08b-fix.md"}, "IR-8b"),
        ]:
            with self.subTest(fields=fields):
                table, draft = self.review_outputs(fields)
                self.assertIn(f"{tag} ACCEPT", table)
                self.assertIn(f"({tag} ACCEPT)", draft)
                self.assertIn(f"- {tag} B1-01", draft)
                self.assertNotIn("IR-IR-", table + draft)

    def test_no_guessing_from_ambiguous_or_malformed_review_tags(self):
        for fields in [
            {"ir": "IR-8", "rep": "IR-W2-9.md"},
            {"ref": "IR-W2-8.md", "rep": "IR-W2-8b.md"},
            {"ir": "untrusted-tag"},
            {"ir": "IR-W2-8bb"},
            {"ir": 8.5},
            {"ref": "prefix-IR-W2-8.md"},
            {"rep": "IR-W2-8.md/other.md"},
            {"rep": "IR-W2-8.md.bak"},
            {"rep": "IR-W2-8-.md"},
            {"rep": ["IR-W2-8.md"]},
        ]:
            with self.subTest(fields=fields):
                table, draft = self.review_outputs(fields)
                self.assertIn("ACCEPT", table)
                self.assertNotIn("IR-", table + draft)
                self.assertNotIn("untrusted-tag", table + draft)

    def test_since_filter(self):
        text = release_notes.build(ledger.load(self.file), self.dir, since="2026-12-13T00:10Z")
        self.assertNotIn("B1-01", text)
        self.assertIn("margin-floor-20", text)


if __name__ == "__main__":
    unittest.main()
