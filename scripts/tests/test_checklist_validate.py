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
        self.assertGreaterEqual(len(problems(d)), 4)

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
