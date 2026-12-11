import contextlib
import io
import json
import os
import subprocess
import sys
import tempfile
import unittest

_ORG_DIR = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "org")
sys.path.insert(0, _ORG_DIR)

import checklist_progress as cp  # noqa: E402

SCRIPT = os.path.join(_ORG_DIR, "checklist_progress.py")


def items(*statuses):
    return [{"id": "R%d" % i, "status": s} for i, s in enumerate(statuses)]


class ComputeTests(unittest.TestCase):
    def test_empty(self):
        r = cp.compute([])
        self.assertEqual(r["total"], 0)
        self.assertEqual(r["implementation_pct"], 0.0)
        self.assertEqual(r["verified_pct"], 0.0)
        self.assertEqual(len(r["by_status"]), 9)
        self.assertTrue(all(v == 0 for v in r["by_status"].values()))

    def test_mixed(self):
        r = cp.compute(items("VERIFIED", "COMPLETED", "WAITING FOR REVIEW",
                             "BLOCKED", "NOT APPLICABLE", "NOT STARTED"))
        self.assertEqual(r["total"], 6)
        self.assertEqual(r["applicable"], 5)
        self.assertEqual(r["not_applicable"], 1)
        self.assertEqual(r["implemented"], 3)
        self.assertEqual(r["verified"], 1)
        self.assertEqual(r["outstanding"], 4)
        self.assertEqual(r["blocked"], 1)
        self.assertEqual(r["awaiting_review"], 1)
        self.assertEqual(r["implementation_pct"], 60.0)
        self.assertEqual(r["verified_pct"], 20.0)
        self.assertEqual(r["by_status"]["NOT APPLICABLE"], 1)
        self.assertEqual(r["by_status"]["IN PROGRESS"], 0)

    def test_not_implemented_statuses(self):
        r = cp.compute(items("IN PROGRESS", "WAITING FOR DEPENDENCY", "REVISION REQUIRED"))
        self.assertEqual(r["implemented"], 0)
        self.assertEqual(r["implementation_pct"], 0.0)
        self.assertEqual(r["outstanding"], 3)

    def test_rounding(self):
        r = cp.compute(items("VERIFIED", "NOT STARTED", "NOT STARTED"))
        self.assertEqual(r["verified_pct"], 33.3)

    def test_all_not_applicable(self):
        r = cp.compute(items("NOT APPLICABLE"))
        self.assertEqual(r["applicable"], 0)
        self.assertEqual(r["implementation_pct"], 0.0)

    def test_whitespace_stripped(self):
        self.assertEqual(cp.compute(items("  VERIFIED\n"))["verified"], 1)

    def test_case_sensitive(self):
        with self.assertRaises(ValueError) as c:
            cp.compute([{"id": "X1", "status": "verified"}])
        self.assertIn("X1", str(c.exception))

    def test_missing_status(self):
        with self.assertRaises(ValueError) as c:
            cp.compute([{"id": "X2"}])
        self.assertIn("X2", str(c.exception))

    def test_non_string_status(self):
        for bad in (None, 5, ["VERIFIED"]):
            with self.subTest(status=bad):
                with self.assertRaises(ValueError) as c:
                    cp.compute([{"id": "S1", "status": bad}])
                self.assertIn("S1", str(c.exception))

    def test_duplicate_id(self):
        with self.assertRaises(ValueError) as c:
            cp.compute([{"id": "D1", "status": "VERIFIED"},
                        {"id": "D1", "status": "BLOCKED"}])
        self.assertIn("D1", str(c.exception))

    def test_bad_ids_name_index(self):
        good = {"id": "ok", "status": "VERIFIED"}
        for bad in ({"status": "VERIFIED"}, {"id": None, "status": "VERIFIED"},
                    {"id": 1, "status": "VERIFIED"}, {"id": ["a"], "status": "VERIFIED"},
                    {"id": {"a": 1}, "status": "VERIFIED"}):
            with self.subTest(item=bad):
                with self.assertRaises(ValueError) as c:
                    cp.compute([good, good.copy() | {"id": "ok2"}, bad])
                self.assertIn("index 2", str(c.exception))

    def test_int_and_bool_ids_not_false_duplicates(self):
        with self.assertRaises(ValueError) as c:
            cp.compute([{"id": 1, "status": "VERIFIED"}, {"id": True, "status": "VERIFIED"}])
        self.assertIn("index 0", str(c.exception))

    def test_non_dict_items_name_index(self):
        for bad in ("x", 5, None, ["a"]):
            with self.subTest(item=bad):
                with self.assertRaises(ValueError) as c:
                    cp.compute([{"id": "a", "status": "VERIFIED"}, bad])
                self.assertIn("index 1", str(c.exception))


class CliTests(unittest.TestCase):
    def write(self, text):
        d = tempfile.TemporaryDirectory()
        self.addCleanup(d.cleanup)
        path = os.path.join(d.name, "in.json")
        with open(path, "w") as f:
            f.write(text)
        return path

    def run_cli(self, text=None, path=None):
        if path is None:
            path = self.write(text)
        out, err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            code = cp.main([path])
        return code, out.getvalue(), err.getvalue()

    def assert_fail(self, text=None, path=None, contains=None):
        code, out, err = self.run_cli(text, path)
        self.assertEqual(code, 2)
        self.assertEqual(out, "")
        self.assertEqual(len(err.strip().splitlines()), 1)
        self.assertTrue(err.startswith("error:"))
        if contains:
            self.assertIn(contains, err)

    def test_ok(self):
        code, out, _ = self.run_cli(json.dumps(items("VERIFIED")))
        self.assertEqual(code, 0)
        self.assertEqual(json.loads(out)["verified"], 1)

    def test_bad_json(self):
        self.assert_fail("{nope")

    def test_value_error(self):
        self.assert_fail(json.dumps([{"id": "Q", "status": "??"}]), contains="Q")

    def test_list_id(self):
        self.assert_fail('[{"id":["a"],"status":"VERIFIED"}]', contains="index 0")

    def test_deep_nesting(self):
        self.assert_fail("[" * 100000)

    def test_non_list_top_level(self):
        self.assert_fail('{"id": "a", "status": "VERIFIED"}')

    def test_missing_file(self):
        self.assert_fail(path=os.path.join(tempfile.gettempdir(), "no-such-dir-xyz", "f.json"))

    def test_wrong_arg_count(self):
        for argv in ([], ["a", "b"]):
            with self.subTest(argv=argv):
                err = io.StringIO()
                with contextlib.redirect_stderr(err):
                    self.assertEqual(cp.main(argv), 2)
                self.assertEqual(len(err.getvalue().strip().splitlines()), 1)

    def test_subprocess_success(self):
        data = items("VERIFIED", "COMPLETED", "NOT APPLICABLE", "IN PROGRESS")
        path = self.write(json.dumps(data))
        p = subprocess.run([sys.executable, SCRIPT, path], capture_output=True, text=True)
        self.assertEqual(p.returncode, 0)
        self.assertEqual(p.stderr, "")
        self.assertEqual(json.loads(p.stdout), cp.compute(data))

    def test_subprocess_failure(self):
        path = self.write('[{"id":["a"],"status":"VERIFIED"}]')
        p = subprocess.run([sys.executable, SCRIPT, path], capture_output=True, text=True)
        self.assertEqual(p.returncode, 2)
        self.assertEqual(p.stdout, "")
        self.assertEqual(len(p.stderr.strip().splitlines()), 1)


ALL_V2 = cp.STATUSES_V2
REAL = os.path.join(os.path.dirname(os.path.dirname(_ORG_DIR)),
                    "docs", "org", "checklist", "programme-checklist.json")


def v2(*rows, **extra):
    """rows: statuses or (status, programme, stage) tuples."""
    reqs = []
    for i, r in enumerate(rows):
        st, prog, stage = (r, "P1", "S1") if not isinstance(r, tuple) else r
        reqs.append({"id": "R%d" % i, "status": st, "programme": prog, "stage": stage})
    doc = {"schema": "ac-checklist/2", "requirements": reqs}
    doc.update(extra)
    return doc


class ComputeV2Tests(unittest.TestCase):
    def test_all_statuses(self):
        self.assertEqual(len(ALL_V2), 12)
        r = cp.compute_v2(v2(*ALL_V2))
        self.assertEqual(r["schema"], "ac-checklist/2")
        self.assertEqual(r["total"], 12)
        self.assertEqual(r["applicable"], 11)
        self.assertEqual(r["not_applicable"], 1)
        self.assertEqual(r["implemented"], 4)
        self.assertEqual(r["verified"], 1)
        self.assertEqual(r["outstanding"], 10)
        self.assertEqual(r["blocked"], 1)
        self.assertEqual(r["awaiting_review"], 1)
        self.assertEqual(r["awaiting_verification"], 1)
        self.assertEqual(r["revision_required"], 1)
        self.assertEqual(r["deferred_by_owner"], 1)
        self.assertEqual(r["accepted_risk"], 1)
        self.assertEqual(r["implementation_pct"], 36.4)
        self.assertEqual(r["verified_pct"], 9.1)
        self.assertEqual(list(r["by_status"]), list(ALL_V2))
        self.assertTrue(all(v == 1 for v in r["by_status"].values()))
        self.assertNotIn("groups", r)

    def test_deferring_does_not_raise_pct(self):
        before = cp.compute_v2(v2("VERIFIED", "NOT STARTED"))
        after = cp.compute_v2(v2("VERIFIED", "DEFERRED BY OWNER"))
        self.assertEqual(before["verified_pct"], 50.0)
        self.assertEqual(after["verified_pct"], 50.0)
        self.assertEqual(after["applicable"], 2)
        risk = cp.compute_v2(v2("VERIFIED", "ACCEPTED RISK"))
        self.assertEqual(risk["applicable"], 2)
        na = cp.compute_v2(v2("VERIFIED", "NOT APPLICABLE"))
        self.assertEqual(na["verified_pct"], 100.0)

    def test_empty(self):
        r = cp.compute_v2(v2())
        self.assertEqual(r["total"], 0)
        self.assertEqual(r["verified_pct"], 0.0)
        self.assertEqual(r["implementation_pct"], 0.0)
        self.assertEqual(len(r["by_status"]), 12)

    def test_duplicate_id(self):
        doc = v2("VERIFIED", "BLOCKED")
        doc["requirements"][1]["id"] = "R0"
        with self.assertRaises(ValueError) as c:
            cp.compute_v2(doc)
        self.assertIn("R0", str(c.exception))

    def test_unknown_status(self):
        for bad in ("COMPLETED", "verified", None, 3):
            with self.subTest(status=bad):
                with self.assertRaises(ValueError) as c:
                    cp.compute_v2(v2(bad))
                self.assertIn("R0", str(c.exception))

    def test_bad_requirements(self):
        for bad in (None, {}, "x"):
            with self.assertRaises(ValueError):
                cp.compute_v2({"schema": "ac-checklist/2", "requirements": bad})
        with self.assertRaises(ValueError):
            cp.compute_v2(v2("VERIFIED") | {"requirements": ["x"]})

    def test_wrong_schema(self):
        for doc in ({"requirements": []}, {"schema": "ac-checklist/1", "requirements": []},
                    {"schema": 2, "requirements": []}):
            with self.assertRaises(ValueError):
                cp.compute_v2(doc)

    def test_groups(self):
        doc = v2(("VERIFIED", "A", "s1"), ("NOT STARTED", "A", "s2"), ("VERIFIED", "B", "s2"))
        g = cp.compute_v2(doc, "programme")["groups"]
        self.assertEqual(list(g), ["A", "B"])
        self.assertEqual(g["A"]["total"], 2)
        self.assertEqual(g["A"]["verified_pct"], 50.0)
        self.assertEqual(g["B"]["verified_pct"], 100.0)
        g = cp.compute_v2(doc, "stage")["groups"]
        self.assertEqual(g["s2"]["total"], 2)
        self.assertEqual(g["s1"]["verified"], 1)

    def test_half_up_pct(self):
        def mk(n, d):
            return v2(*(["VERIFIED"] * n + ["NOT STARTED"] * (d - n)))
        for n, d, want in ((1, 16, 6.3), (3, 48, 6.3), (15, 48, 31.3), (0, 0, 0.0)):
            with self.subTest(n=n, d=d):
                r = cp.compute_v2(mk(n, d))
                self.assertEqual(r["verified_pct"], want)
                g = cp.compute_v2(mk(n, d), "programme")["groups"]
                if d:
                    self.assertEqual(g["P1"]["verified_pct"], want)
        for n, d, want in ((1, 16, 6.3), (3, 48, 6.3), (15, 48, 31.3)):
            with self.subTest(impl=(n, d)):
                doc = v2(*(["IMPLEMENTED"] * n + ["NOT STARTED"] * (d - n)))
                self.assertEqual(cp.compute_v2(doc)["implementation_pct"], want)
                self.assertEqual(cp.compute_v2(doc, "stage")["groups"]["S1"]["implementation_pct"], want)

    def test_group_missing_key(self):
        doc = v2("VERIFIED")
        del doc["requirements"][0]["stage"]
        with self.assertRaises(ValueError):
            cp.compute_v2(doc, "stage")


class CliV2Tests(unittest.TestCase):
    def write(self, text):
        d = tempfile.TemporaryDirectory()
        self.addCleanup(d.cleanup)
        path = os.path.join(d.name, "in.json")
        with open(path, "w") as f:
            f.write(text)
        return path

    def assert_fail(self, text, *extra, contains=None):
        code, out, err = self.run_args(text, *extra)
        self.assertEqual(code, 2)
        self.assertEqual(out, "")
        self.assertEqual(len(err.strip().splitlines()), 1)
        self.assertTrue(err.startswith("error:"))
        if contains:
            self.assertIn(contains, err)

    def run_args(self, text, *extra):
        path = self.write(text)
        out, err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            code = cp.main([path, *extra])
        return code, out.getvalue(), err.getvalue()

    def test_v2_ok(self):
        code, out, _ = self.run_args(json.dumps(v2("VERIFIED", "BLOCKED")))
        self.assertEqual(code, 0)
        self.assertEqual(json.loads(out)["schema"], "ac-checklist/2")

    def test_v1_unchanged(self):
        code, out, _ = self.run_args(json.dumps(items("VERIFIED", "COMPLETED")))
        self.assertEqual(code, 0)
        expected = {
            "total": 2, "applicable": 2, "not_applicable": 0, "implemented": 2,
            "verified": 1, "outstanding": 1, "blocked": 0, "awaiting_review": 0,
            "implementation_pct": 100.0, "verified_pct": 50.0,
            "by_status": {s: 0 for s in cp.STATUSES} | {"VERIFIED": 1, "COMPLETED": 1},
        }
        self.assertEqual(json.loads(out), expected)
        self.assertEqual(out, json.dumps(expected, indent=2) + "\n")

    def test_v1_rounding_unchanged(self):
        # v1 keeps float round(): 3/48 -> 6.2 (half-even), by design.
        r = cp.compute(items(*(["VERIFIED"] * 3 + ["NOT STARTED"] * 45)))
        self.assertEqual(r["verified_pct"], 6.2)

    def test_duplicate_key_v2(self):
        text = ('{"schema":"ac-checklist/2","requirements":[{"id":"R0",'
                '"status":"NOT STARTED","status":"VERIFIED"}]}')
        self.assert_fail(text, contains="duplicate key")

    def test_duplicate_key_v1_unchanged(self):
        code, out, _ = self.run_args('[{"id":"R0","status":"NOT STARTED","status":"VERIFIED"}]')
        self.assertEqual(code, 0)
        self.assertEqual(json.loads(out)["verified"], 1)

    def test_by_empty_or_padded(self):
        for bad in ("", " A", "A ", "\tA"):
            for by in ("programme", "stage"):
                with self.subTest(value=bad, by=by):
                    doc = v2("VERIFIED")
                    doc["requirements"][0][by] = bad
                    self.assert_fail(json.dumps(doc), "--by", by, contains="R0")
                    code, _, _ = self.run_args(json.dumps(doc))
                    self.assertEqual(code, 0)

    def test_half_up_in_cli_groups(self):
        doc = v2(*([("VERIFIED", "A", "s")] * 3 + [("NOT STARTED", "A", "s")] * 45))
        code, out, _ = self.run_args(json.dumps(doc), "--by", "programme")
        r = json.loads(out)
        self.assertEqual(r["verified_pct"], 6.3)
        self.assertEqual(r["groups"]["A"]["verified_pct"], 6.3)

    def test_by_programme_and_stage(self):
        text = json.dumps(v2(("VERIFIED", "A", "x"), ("BLOCKED", "B", "x")))
        for by, keys in (("programme", ["A", "B"]), ("stage", ["x"])):
            code, out, _ = self.run_args(text, "--by", by)
            self.assertEqual(code, 0)
            self.assertEqual(list(json.loads(out)["groups"]), keys)

    def test_by_before_file(self):
        path = self.write(json.dumps(v2("VERIFIED")))
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            self.assertEqual(cp.main(["--by", "stage", path]), 0)
        self.assertIn("groups", json.loads(out.getvalue()))

    def test_by_with_v1_is_error(self):
        code, out, err = self.run_args(json.dumps(items("VERIFIED")), "--by", "programme")
        self.assertEqual(code, 2)
        self.assertEqual(out, "")
        self.assertTrue(err.startswith("error:"))
        self.assertIn("ac-checklist/2", err)

    def test_by_bad_value(self):
        for argv in (("--by", "owner"), ("--by",)):
            code, out, err = self.run_args(json.dumps(v2("VERIFIED")), *argv)
            self.assertEqual((code, out), (2, ""))
            self.assertTrue(err.startswith("error:"))

    def test_wrong_schema_cli(self):
        for text in ('{"requirements": []}', '{"schema": "ac-checklist/9", "requirements": []}'):
            self.assert_fail(text, contains="schema")

    def test_duplicate_and_unknown_cli(self):
        doc = v2("VERIFIED", "BLOCKED")
        doc["requirements"][1]["id"] = "R0"
        self.assert_fail(json.dumps(doc), contains="R0")
        self.assert_fail(json.dumps(v2("NOPE")), contains="R0")

    def test_real_checklist(self):
        p = subprocess.run([sys.executable, SCRIPT, REAL, "--by", "programme"],
                           capture_output=True, text=True)
        self.assertEqual(p.returncode, 0, p.stderr)
        r = json.loads(p.stdout)
        self.assertEqual(r["schema"], "ac-checklist/2")
        with open(REAL, encoding="utf-8") as f:
            rows = len(json.load(f)["requirements"])
        self.assertGreater(rows, 0)
        self.assertEqual(r["total"], rows)
        self.assertEqual(sum(r["by_status"].values()), r["total"])
        self.assertEqual(sum(g["total"] for g in r["groups"].values()), r["total"])


if __name__ == "__main__":
    unittest.main()
