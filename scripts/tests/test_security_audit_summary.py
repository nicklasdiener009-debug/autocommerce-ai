import contextlib
import io
import json
import re
import sys
import tempfile
import unittest
from pathlib import Path

SCRIPTS_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(SCRIPTS_DIR / "security"))

import audit_summary as aus  # noqa: E402


def advisory(severity, module="pkg", title="t", paths=None):
    return {
        "severity": severity,
        "module_name": module,
        "vulnerable_versions": "<1.0.0",
        "title": title,
        "findings": [{"paths": paths or ["apps__backend>pkg"]}],
    }


class AuditSummaryTest(unittest.TestCase):
    def run_main(self, report, *extra):
        with tempfile.TemporaryDirectory() as tmp:
            p = Path(tmp) / "audit.json"
            p.write_text(json.dumps(report) if not isinstance(report, str) else report)
            out, err = io.StringIO(), io.StringIO()
            with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
                code = aus.main([str(p), *extra])
            return code, out.getvalue(), err.getvalue()

    def test_sorted_by_severity_and_exit_code(self):
        report = {"advisories": {"1": advisory("moderate", "glob"), "2": advisory("critical", "zz")}}
        code, out, _ = self.run_main(report)
        self.assertEqual(code, 1)
        lines = out.splitlines()
        self.assertIn("critical", lines[2])
        self.assertIn("moderate", lines[3])

    def test_below_threshold_passes(self):
        code, out, _ = self.run_main({"advisories": {"1": advisory("moderate")}})
        self.assertEqual(code, 0)
        self.assertIn("moderate", out)
        code, _, _ = self.run_main({"advisories": {"1": advisory("moderate")}}, "--fail-on", "moderate")
        self.assertEqual(code, 1)

    def test_empty_report(self):
        code, out, _ = self.run_main({"advisories": {}})
        self.assertEqual(code, 0)
        self.assertIn("| none |", out)

    def test_untrusted_cells_are_escaped(self):
        report = {"advisories": {"1": advisory("low", "a|b", "x\n| injected |")}}
        _, out, _ = self.run_main(report)
        row = out.splitlines()[2]
        self.assertIn("a\\|b", row)
        self.assertNotIn("\n", row)
        self.assertEqual(len(re.findall(r"(?<!\\)\|", row)), 6)

    def test_bad_input(self):
        code, _, err = self.run_main("not json")
        self.assertEqual(code, 2)
        self.assertIn("cannot read", err)
        code, _, _ = self.run_main([1, 2])
        self.assertEqual(code, 2)

    def test_unknown_severity_does_not_fail_build(self):
        code, _, _ = self.run_main({"advisories": {"1": advisory("weird")}})
        self.assertEqual(code, 0)


if __name__ == "__main__":
    unittest.main()
