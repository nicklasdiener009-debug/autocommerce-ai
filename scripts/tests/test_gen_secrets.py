"""Unit tests for scripts/ops/gen_secrets.py (B162-02)."""

import contextlib
import io
import os
import stat
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent.parent
sys.path.insert(0, str(ROOT / "scripts" / "ops"))

import gen_secrets as gs  # noqa: E402
import preflight as pf  # noqa: E402


def parse(text):
    return dict(l.split("=", 1) for l in text.splitlines() if l and not l.startswith("#"))


class GenSecretsTest(unittest.TestCase):
    def test_all_required_secrets_generated_strong_and_unique(self):
        text, generated, _ = gs.build()
        env = parse(text)
        want = [n for n, k, r, *_ in pf.SPECS if k == "secret" and r]
        self.assertEqual(sorted(generated), sorted(want))
        for n in ("ORDER_LINK_SECRET", "SUPPORT_EMAIL_HASH_KEY", "MARKETING_CONSENT_HASH_KEY",
                  "JWT_SECRET", "COOKIE_SECRET"):
            self.assertIn(n, env)
        vals = [env[n] for n in want]
        self.assertEqual(len(set(vals)), len(vals))
        for v in vals:
            self.assertIsNone(pf.is_weak(v, pf.MIN_SECRET_LEN))

    def test_preflight_has_no_secret_findings(self):
        text, _, _ = gs.build()
        env = {k: v for k, v in parse(text).items() if v}
        rows = pf.check_all(env)
        bad = [r for r in rows if r[0] == "BLOCK" and "secret" in r[2].lower() and "weak" in r[2]]
        self.assertEqual(bad, [])

    def test_never_overwrites_and_never_prints_values(self):
        with tempfile.TemporaryDirectory() as d:
            out = Path(d) / ".env.production.template"
            buf, err = io.StringIO(), io.StringIO()
            with contextlib.redirect_stdout(buf), contextlib.redirect_stderr(err):
                self.assertEqual(gs.main(["--out", str(out)]), 0)
            written = out.read_text()
            for v in parse(written).values():
                if len(v) >= 32:
                    self.assertNotIn(v, buf.getvalue() + err.getvalue())
            self.assertEqual(stat.S_IMODE(os.stat(out).st_mode), 0o600)
            with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(err):
                self.assertEqual(gs.main(["--out", str(out)]), 2)
            self.assertEqual(out.read_text(), written)

    def test_two_runs_differ(self):
        self.assertNotEqual(gs.build()[0], gs.build()[0])


if __name__ == "__main__":
    unittest.main()
