import os
import subprocess
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "org"))
import staging_rehearsal as sr  # noqa: E402

GOOD = {"DATABASE_URL": "postgres://x", "JWT_SECRET": "a", "COOKIE_SECRET": "b"}


def fake_runner(rc_by_cmd):
    def run(argv, **kw):
        key = argv[-1] if argv[-1] != "checkout.spec.ts" else "smoke"
        return subprocess.CompletedProcess(argv, rc_by_cmd.get(key, 0), stdout="ok\n", stderr="")
    return run


class RehearsalTests(unittest.TestCase):
    def test_all_pass(self):
        rows = sr.rehearse(GOOD, "http://localhost:9000/health", 5,
                           runner=fake_runner({}), health=lambda u: (True, "HTTP 200"))
        self.assertEqual([r for _, r, _ in rows], ["PASS"] * 5)

    def test_failure_skips_later_steps_and_nonzero_exit(self):
        rows = sr.rehearse(GOOD, "http://localhost:9000/health", 5,
                           runner=fake_runner({"db:migrate": 1}), health=lambda u: (True, ""))
        self.assertEqual([r for _, r, _ in rows], ["PASS", "FAIL", "SKIP", "SKIP", "SKIP"])
        with tempfile.TemporaryDirectory() as d:
            out = os.path.join(d, "t.md")
            self.assertEqual(sr.main(["--out", out, "--dry-run"]), 1)
            self.assertIn("| env preflight | FAIL |", open(out, encoding="utf-8").read())

    def test_live_stripe_key_and_missing_env_refused(self):
        env = dict(GOOD, STRIPE_SECRET_KEY="sk_" + "live_abc")
        self.assertFalse(sr.check_env(env)[0])
        self.assertFalse(sr.check_env({})[0])

    def test_health_refuses_non_local_host(self):
        ok, detail = sr.check_health("https://example.com/health")
        self.assertFalse(ok)
        self.assertIn("non-local", detail)


if __name__ == "__main__":
    unittest.main()
