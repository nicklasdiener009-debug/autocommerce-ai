import json
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "org"))
import hygiene_check as h  # noqa: E402

# Fake secrets only by concatenation, never as one literal.
FAKE_SK = "sk_" + "live_" + "A1b2C3d4E5f6G7h8"
FAKE_WH = "whsec_" + "Zz9Yy8Xx7Ww6Vv5U"


class RepoIsClean(unittest.TestCase):
    def test_deps(self):
        self.assertEqual(h.check_deps(), [])

    def test_env(self):
        self.assertEqual(h.check_env(), [])

    def test_secrets(self):
        self.assertEqual(h.check_secrets(), [])


class Fixtures(unittest.TestCase):
    def mk(self, files):
        d = Path(tempfile.mkdtemp())
        for k, v in files.items():
            (d / k).parent.mkdir(parents=True, exist_ok=True)
            (d / k).write_text(v if isinstance(v, str) else json.dumps(v))
        return d

    LOCK = "importers:\n\n  .:\n    dependencies:\n      a:\n        specifier: 1.0.0\n        version: 1.0.0\n\npackages:\n"

    def test_floating_and_drift(self):
        d = self.mk({"pnpm-lock.yaml": self.LOCK, "package.json": {"dependencies": {"a": "^1.0.0"}}})
        e = h.check_deps(d)
        self.assertTrue(any("floating" in x for x in e))
        self.assertTrue(any("lockfile" in x for x in e))

    def test_pinned_ok(self):
        d = self.mk({"pnpm-lock.yaml": self.LOCK, "package.json": {"dependencies": {"a": "1.0.0"}}})
        self.assertEqual(h.check_deps(d), [])

    def test_env_secret_and_undocumented(self):
        d = self.mk({
            "docs/x.md": "KNOWN",
            "apps/backend/.env.example": f"KNOWN=1\nSTRIPE_KEY={FAKE_SK}\nHOOK={FAKE_WH}\nBARE=1\n",
        })
        e = h.check_env(d)
        self.assertEqual(sum("real secret" in x for x in e), 2)
        self.assertTrue(any("BARE" in x for x in e))

    def test_env_comment_counts_as_doc(self):
        d = self.mk({"docs/x.md": "", "apps/backend/.env.example": "# What it does\nFOO_BAR=\n"})
        self.assertEqual(h.check_env(d), [])

    def test_secret_scan_rules(self):
        ok = "on:\n  pull_request:\n  push:\n    branches: [main]\njobs:\n  s:\n    steps:\n      - with:\n          fetch-depth: 0\n      - run: gitleaks detect\n"
        self.assertEqual(h.check_secrets(self.mk({".github/workflows/ci.yml": ok})), [])
        bad = ok.replace("  pull_request:\n", "  pull_request:\n    paths: ['x']\n")
        self.assertTrue(h.check_secrets(self.mk({".github/workflows/ci.yml": bad})))
        self.assertTrue(h.check_secrets(self.mk({".github/workflows/ci.yml": ok.replace("gitleaks", "x")})))
        self.assertTrue(h.check_secrets(self.mk({".github/workflows/ci.yml": ok.replace("fetch-depth: 0", "")})))
        self.assertTrue(h.check_secrets(self.mk({".github/workflows/ci.yml": ok, ".gitleaksignore": "*:*\n"})))


if __name__ == "__main__":
    unittest.main()
