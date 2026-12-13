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

    def test_run_cmd_strips_colour_codes_and_reads_stderr(self):
        def run(argv, **kw):
            return subprocess.CompletedProcess(argv, 0, stdout="x\n", stderr="\x1b[32minfo\x1b[39m: done\n")
        ok, detail = sr.run_cmd(["x"], 5, run)
        self.assertEqual((ok, detail), (True, "rc=0 info: done"))

    def test_run_cmd_prefers_a_summary_line_and_skips_markup(self):
        def run(argv, **kw):
            return subprocess.CompletedProcess(argv, 0, stdout="Tests: 3 passed, 3 total\nForce exiting Jest\n<hint x/>\n", stderr="")
        self.assertEqual(sr.run_cmd(["x"], 5, run)[1], "rc=0 Tests: 3 passed, 3 total")

    def test_probe_starts_waits_and_stops_the_server(self):
        class P:
            pid = 99999999
            returncode = None
            def poll(self): return None
            def wait(self, timeout=None): return 0
        answers = iter([(False, "refused"), (False, "refused"), (True, "HTTP 200")])
        started = []
        ok, detail = sr.probe_with_server(
            "http://localhost:9000/health", 60, health=lambda u, t=5.0: next(answers),
            popen=lambda *a, **k: started.append(a) or P(), sleep=lambda s: None)
        self.assertEqual((ok, detail), (True, "HTTP 200"))
        self.assertEqual(started[0][0], sr.SERVER_CMD)

    def test_probe_reports_a_server_that_exits(self):
        class P:
            pid = 99999999
            returncode = 1
            def poll(self): return 1
        ok, detail = sr.probe_with_server("http://localhost:9000/health", 60,
                                          popen=lambda *a, **k: P(), sleep=lambda s: None)
        self.assertFalse(ok)
        self.assertIn("server exited", detail)

    def test_health_refuses_non_local_host(self):
        ok, detail = sr.check_health("https://example.com/health")
        self.assertFalse(ok)
        self.assertIn("non-local", detail)


if __name__ == "__main__":
    unittest.main()
