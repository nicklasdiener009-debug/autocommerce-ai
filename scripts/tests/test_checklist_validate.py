import contextlib
import copy
import io
import json
import os
import subprocess
import sys
import tempfile
import unittest

_ORG_DIR = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "org")
sys.path.insert(0, _ORG_DIR)

import checklist_validate as cv  # noqa: E402

SCRIPT = os.path.join(_ORG_DIR, "checklist_validate.py")
REAL = os.path.join(os.path.dirname(_ORG_DIR), "..", "docs", "org", "checklist", "programme-checklist.json")
TS = "2026-12-11T16:00:00Z"


def req(rid, **kw):
    r = {
        "id": rid, "programme": "RESTORATION", "stage": "E", "title": "t", "priority": "P1",
        "depends_on": [], "agent": "", "status": "READY", "evidence_class": "not-tested",
        "evidence": "", "files": [], "commits": [], "prs": [], "tests": "", "reviewer": "",
        "blocker": "", "origin": "new",
        "history": [{"at": TS, "from": None, "to": "READY", "by": "CEO", "note": "n"}],
        "last_reconciled": None,
    }
    r.update(kw)
    return r


def doc(*reqs, **kw):
    d = {"schema": "ac-checklist/2", "title": "t", "updated_at": TS, "last_reconciliation": None,
         "requirements": list(reqs), "reconciliations": []}
    d.update(kw)
    return d


def rec(rid="REC-0001"):
    return {"id": rid, "requested_at": TS, "started_at": TS, "finished_at": TS,
            "trigger": "ceo", "summary": "s", "changed": [{"id": "A", "from": None, "to": "READY"}],
            "blockers": []}


def set_status(r, status, **kw):
    r["status"] = status
    r["history"][-1]["to"] = status
    r.update(kw)
    return r


def problems(data):
    return [m for _, m in cv.validate_data(data)]


class RuleTests(unittest.TestCase):
    def assertProblem(self, data, text):
        got = problems(data)
        self.assertTrue(any(text in m for m in got), "%r not in %r" % (text, got))

    def test_real_file_passes(self):
        n, probs = cv.validate_file(REAL)
        self.assertEqual(probs, [])
        self.assertGreater(n, 0)

    def test_minimal_valid(self):
        self.assertEqual(problems(doc(req("A"), req("B", depends_on=["A"]))), [])

    def test_valid_with_reconciliation(self):
        self.assertEqual(problems(doc(req("A"), reconciliations=[rec()], last_reconciliation="REC-0001")), [])

    def test_bad_schema(self):
        self.assertProblem(doc(req("A"), schema="ac-checklist/1"), "schema must be")

    def test_top_level_missing_and_type(self):
        d = doc(req("A"))
        del d["title"]
        d["requirements"] = {}
        got = problems(d)
        self.assertTrue(any("missing field 'title'" in m for m in got))
        self.assertTrue(any("requirements has wrong type" in m for m in got))

    def test_duplicate_id(self):
        self.assertProblem(doc(req("A"), req("A")), "duplicate id")

    def test_bad_id_pattern(self):
        self.assertProblem(doc(req("a-1")), "id does not match")
        self.assertProblem(doc(req("-A")), "id does not match")

    def test_unknown_fields_everywhere(self):
        r = req("A", extra=1)
        r["history"][0]["oops"] = 1
        d = doc(r, reconciliations=[dict(rec(), zzz=1)], bogus=1)
        d["reconciliations"][0]["changed"][0]["q"] = 1
        got = problems(d)
        for name in ("'bogus'", "'extra'", "'oops'", "'zzz'", "'q'"):
            self.assertTrue(any("unknown field" in m and name in m for m in got), name)

    def test_missing_required_field(self):
        r = req("A")
        del r["tests"]
        self.assertProblem(doc(r), "missing field 'tests'")

    def test_bad_enums(self):
        self.assertProblem(doc(req("A", status="DONE")), "status must be one of")
        self.assertProblem(doc(req("A", priority="P9")), "priority must be one of")
        self.assertProblem(doc(req("A", evidence_class="vibes")), "evidence_class must be")
        self.assertProblem(doc(req("A", origin="guess")), "origin must be")

    def test_wrong_types(self):
        self.assertProblem(doc(req("A", files="x")), "files must be an array of strings")
        self.assertProblem(doc(req("A", title="")), "title must be a non-empty string")
        self.assertProblem(doc(req("A", tests=3)), "tests must be a string")

    def test_verified_without_reviewer(self):
        r = set_status(req("A"), "VERIFIED", evidence="e")
        self.assertProblem(doc(r), "VERIFIED requires non-empty reviewer")

    def test_verified_without_evidence(self):
        r = set_status(req("A"), "VERIFIED", reviewer="rv")
        self.assertProblem(doc(r), "requires non-empty evidence")

    def test_evidence_required_statuses(self):
        for s in ("IMPLEMENTED", "AWAITING REVIEW", "AWAITING VERIFICATION", "ACCEPTED RISK"):
            self.assertProblem(doc(set_status(req("A"), s)), "requires non-empty evidence")
        self.assertEqual(problems(doc(set_status(req("A"), "IMPLEMENTED", evidence="e"))), [])

    def test_blocked_without_blocker(self):
        self.assertProblem(doc(set_status(req("A"), "BLOCKED")), "BLOCKED requires non-empty blocker")
        self.assertEqual(problems(doc(set_status(req("A"), "BLOCKED", blocker="b"))), [])

    def test_dangling_dependency(self):
        self.assertProblem(doc(req("A", depends_on=["ZZ"])), "unknown id 'ZZ'")

    def test_self_dependency(self):
        self.assertProblem(doc(req("A", depends_on=["A"])), "references itself")

    def test_cycle(self):
        d = doc(req("A", depends_on=["B"]), req("B", depends_on=["C"]), req("C", depends_on=["A"]))
        self.assertProblem(d, "dependency cycle")

    def test_diamond_is_not_cycle(self):
        d = doc(req("A"), req("B", depends_on=["A"]), req("C", depends_on=["A"]),
                req("D", depends_on=["B", "C"]))
        self.assertEqual(problems(d), [])

    def test_history_mismatch(self):
        r = req("A")
        r["history"][0]["to"] = "VERIFIED"
        self.assertProblem(doc(r), "does not equal status")

    def test_history_empty_and_bad_status(self):
        self.assertProblem(doc(req("A", history=[])), "history must not be empty")
        r = req("A")
        r["history"][0]["from"] = "NOPE"
        self.assertProblem(doc(r), "history[0].from")

    def test_bad_timestamps(self):
        for bad in ("2026-12-11 16:00:00", "2026-12-11T16:00:00+00:00", "2026-13-11T16:00:00Z"):
            self.assertProblem(doc(req("A"), updated_at=bad), "updated_at must be")
        r = req("A", last_reconciled="yesterday")
        self.assertProblem(doc(r), "last_reconciled must be")
        r = req("A")
        r["history"][0]["at"] = "2026-12-11"
        self.assertProblem(doc(r), "history[0].at must be")
        bad = rec()
        bad["finished_at"] = "soon"
        self.assertProblem(doc(req("A"), reconciliations=[bad]), "finished_at must be")

    def test_unsorted_rows(self):
        self.assertProblem(doc(req("B"), req("A")), "not sorted by id")

    def test_bad_last_reconciliation(self):
        self.assertProblem(doc(req("A"), last_reconciliation="REC-9999"), "does not name an existing")

    def test_duplicate_reconciliation(self):
        self.assertProblem(doc(req("A"), reconciliations=[rec(), rec()]), "duplicate reconciliation id")

    def test_bad_reconciliation_fields(self):
        r = rec()
        r["trigger"] = "cron"
        r["changed"][0]["to"] = "WAT"
        got = problems(doc(req("A"), reconciliations=[r]))
        self.assertTrue(any("trigger must be" in m for m in got))
        self.assertTrue(any("changed[0].to" in m for m in got))

    def test_multiple_problems_collected(self):
        d = doc(req("B", status="X"), req("A", depends_on=["A"]), schema="bad")
        self.assertEqual(sorted(cv.validate_data(d)), sorted([
            ("$", "schema must be 'ac-checklist/2', got 'bad'"),
            ("$", "requirements are not sorted by id"),
            ("B", "status must be one of %s, got 'X'" % ", ".join(cv.STATUSES)),
            ("B", "last history entry to='READY' does not equal status 'X'"),
            ("A", "depends_on references itself"),
        ]))

    def test_surrogate_rejected(self):
        self.assertProblem(doc(req("A\ud800")), "not valid UTF-8")
        self.assertProblem(doc(req("A", title="x\udc00")), "not valid UTF-8")
        d = doc(req("A"))
        d["\ud800"] = 1
        self.assertProblem(d, "key at $ is not valid UTF-8")

    def test_id_trailing_newline(self):
        self.assertProblem(doc(req("A\n")), "id does not match")

    def test_non_ascii_digits_in_timestamp(self):
        for bad in ("\u0662026-12-11T16:00:00Z", "\uff12026-12-11T16:00:00Z", TS + "\n"):
            self.assertProblem(doc(req("A"), updated_at=bad), "updated_at must be")

    def test_prs_must_be_numbers(self):
        for bad in ("abc", "0", "012", "#5", "5\n", "\u0662"):
            self.assertProblem(doc(req("A", prs=[bad])), "prs entries must be PR numbers")
        self.assertEqual(problems(doc(req("A", prs=["5", "123"]))), [])

    def test_whitespace_padding(self):
        for key in ("programme", "stage", "title", "agent"):
            self.assertProblem(doc(req("A", **{key: " x"})), "%s must not have leading" % key)
            self.assertProblem(doc(req("A", **{key: "x\n"})), "%s must not have leading" % key)
        self.assertProblem(doc(req("A", priority="P1 ")), "priority must not have leading")
        self.assertProblem(doc(req("A", status=" READY")), "status must not have leading")
        self.assertProblem(doc(req(" A")), "id must not have leading")

    def test_one_cycle_per_component(self):
        n = 60
        names = ["R%03d" % i for i in range(n)]
        d = doc(*[req(x, depends_on=[y for y in names if y != x]) for x in names])
        cyc = [m for m in problems(d) if "dependency cycle" in m]
        self.assertEqual(len(cyc), 1)
        two = doc(req("A", depends_on=["B"]), req("B", depends_on=["A"]),
                  req("C", depends_on=["D"]), req("D", depends_on=["C"]))
        self.assertEqual([m for m in problems(two) if "cycle" in m],
                         ["dependency cycle: A -> B -> A", "dependency cycle: C -> D -> C"])

    def test_long_chain_fast(self):
        import time
        n = 50000
        rows = [req("R%06d" % i, depends_on=["R%06d" % (i - 1)] if i else []) for i in range(n)]
        t0 = time.time()
        self.assertEqual(problems(doc(*rows)), [])
        self.assertLess(time.time() - t0, 20)

    def test_non_object_top_level(self):
        self.assertProblem([], "top level must be an object")

    def test_input_not_mutated(self):
        d = doc(req("A"))
        before = copy.deepcopy(d)
        cv.validate_data(d)
        self.assertEqual(d, before)


class CliTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)

    def write(self, name, data, raw=False):
        p = os.path.join(self.tmp.name, name)
        with open(p, "w", encoding="utf-8") as f:
            f.write(data if raw else json.dumps(data, indent=2))
        return p

    def run_cli(self, *args):
        return subprocess.run([sys.executable, SCRIPT, *args], capture_output=True, text=True)

    def test_exit_0(self):
        p = self.write("ok.json", doc(req("A")))
        r = self.run_cli(p)
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertEqual(r.stdout.strip(), "ok: %s (1 requirements)" % p)

    def test_exit_1_lines_and_multiple(self):
        p = self.write("bad.json", doc(req("A", priority="P9", depends_on=["A"])))
        r = self.run_cli(p)
        self.assertEqual(r.returncode, 1)
        lines = r.stdout.strip().splitlines()
        self.assertGreaterEqual(len(lines), 2)
        self.assertTrue(all(l.startswith("%s: A: " % p) for l in lines), lines)

    def test_exit_2_missing_file(self):
        r = self.run_cli(os.path.join(self.tmp.name, "nope.json"))
        self.assertEqual(r.returncode, 2)
        self.assertNotIn("Traceback", r.stderr)

    def test_exit_2_bad_json(self):
        r = self.run_cli(self.write("x.json", "{not json", raw=True))
        self.assertEqual(r.returncode, 2)
        self.assertNotIn("Traceback", r.stderr)

    def test_exit_2_unknown_option(self):
        self.assertEqual(self.run_cli("--bogus").returncode, 2)

    def test_exit_2_binary_file(self):
        p = os.path.join(self.tmp.name, "b.json")
        with open(p, "wb") as f:
            f.write(b"\xff\xfe\x00")
        r = self.run_cli(p)
        self.assertEqual(r.returncode, 2)
        self.assertNotIn("Traceback", r.stderr)

    def test_duplicate_keys_reported(self):
        raw = json.dumps(doc(req("A")), indent=2).replace(
            '"status": "READY"', '"status": "NOT STARTED", "status": "READY"')
        p = self.write("d.json", raw, raw=True)
        r = self.run_cli(p)
        self.assertEqual(r.returncode, 1)
        self.assertIn('%s: A: duplicate key "status"' % p, r.stdout)
        p2 = self.write("d2.json", '{"schema": 1, "schema": 2}', raw=True)
        self.assertIn('%s: $: duplicate key "schema"' % p2, self.run_cli(p2).stdout)

    def test_surrogate_no_traceback(self):
        raw = json.dumps(doc(req("A\ud800"))).replace("\\\\", "\\")
        p = self.write("s.json", raw, raw=True)
        r = self.run_cli(p)
        self.assertEqual(r.returncode, 1)
        self.assertNotIn("Traceback", r.stderr)
        self.assertIn("not valid UTF-8", r.stdout)

    def test_default_discovery_passes(self):
        r = self.run_cli()
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        self.assertIn("ok: ", r.stdout)

    def test_main_in_process(self):
        p = self.write("ok.json", doc(req("A")))
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            self.assertEqual(cv.main([p]), 0)

    def test_multiple_files_mixed(self):
        good = self.write("g.json", doc(req("A")))
        bad = self.write("b.json", doc(req("B"), req("A")))
        r = self.run_cli(good, bad)
        self.assertEqual(r.returncode, 1)
        self.assertIn("ok: " + good, r.stdout)
        self.assertIn("not sorted", r.stdout)


if __name__ == "__main__":
    unittest.main()
