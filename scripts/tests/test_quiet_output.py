"""AG-015-49: quiet-output wrapper, summary parser and PreToolUse hook."""
import importlib.util
import json
import os
import pathlib
import subprocess
import sys
import tempfile
import unittest

ORG = pathlib.Path(__file__).resolve().parents[1] / "org"


def load(name):
    spec = importlib.util.spec_from_file_location(name, ORG / f"{name}.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


hook = load("quiet_hook")


class HookRewrite(unittest.TestCase):
    def test_wraps_known_noisy_commands(self):
        for cmd in (
            "pnpm test",
            "pnpm --filter backend test:unit",
            "pnpm run typecheck",
            "TEST_TYPE=unit jest --runInBand",
            "npx tsc --noEmit",
            "pnpm exec eslint .",
            "next build",
            "medusa build",
            "npx playwright test --project=chromium",
        ):
            out = hook.rewrite(cmd)
            self.assertIsNotNone(out, cmd)
            self.assertIn("scripts/org/quiet.sh", out)

    def test_passes_everything_else_through(self):
        for cmd in (
            "git status",
            "pnpm install",
            "pnpm test | tail -5",
            "pnpm test && pnpm lint",
            "pnpm test > out.txt",
            "echo $(pnpm test)",
            "pnpm test\nrm -rf x",
            "scripts/org/quiet.sh pnpm test",
            "pnpm dev",
            "",
        ):
            self.assertIsNone(hook.rewrite(cmd), cmd)

    def test_env_words_kept_outside_wrapper(self):
        out = hook.rewrite("TEST_TYPE=unit jest")
        self.assertTrue(out.startswith("env TEST_TYPE=unit "))

    def test_review_fixes(self):
        out = hook.rewrite("pnpm test")
        self.assertNotIn("CLAUDE_PROJECT_DIR", out)
        self.assertTrue(out.startswith(str(ORG)) or out.startswith("'" + str(ORG)))
        for cmd in ("pnpm test:watch", "jest --watch", "pnpm dev", "vitest --ui",
                    "/x/quiet.sh pnpm test", "env A=b /x/quiet.sh pnpm test"):
            self.assertIsNone(hook.rewrite(cmd), cmd)
        self.assertIsNotNone(hook.rewrite("pnpm test --reporter quiet.sh"))

    def test_settings_hook_fail_open(self):
        cmd = json.loads((ORG.parents[1] / ".claude/settings.json").read_text())["hooks"]["PreToolUse"][0]["hooks"][0]["command"]
        with tempfile.TemporaryDirectory() as d:
            r = subprocess.run(["sh", "-c", cmd], env=dict(os.environ, CLAUDE_PROJECT_DIR=d), capture_output=True, text=True)
            self.assertEqual((r.returncode, r.stdout), (0, ""))
        r = subprocess.run(["sh", "-c", cmd], input=json.dumps({"tool_name": "Bash", "tool_input": {"command": "pnpm test"}}),
                           env=dict(os.environ, CLAUDE_PROJECT_DIR=str(ORG.parents[1])), capture_output=True, text=True)
        self.assertIn("deny", r.stdout)

    def _run(self, payload, env_extra=None):
        env = dict(os.environ, **(env_extra or {}))
        return subprocess.run(
            [sys.executable, "-I", str(ORG / "quiet_hook.py")],
            input=payload, capture_output=True, text=True, env=env,
        )

    def test_hook_output_shape_and_failsafe(self):
        ok = self._run(json.dumps({"tool_name": "Bash", "tool_input": {"command": "pnpm test"}}))
        out = json.loads(ok.stdout)["hookSpecificOutput"]
        self.assertEqual(out["permissionDecision"], "deny")
        self.assertNotIn("updatedInput", out)
        self.assertIn("scripts/org/quiet.sh pnpm test", out["permissionDecisionReason"])
        for bad in ("not json", "", json.dumps({"tool_name": "Read"})):
            r = self._run(bad)
            self.assertEqual((r.returncode, r.stdout), (0, ""))
        off = self._run(json.dumps({"tool_name": "Bash", "tool_input": {"command": "pnpm test"}}), {"AC_QUIET_HOOK": "off"})
        self.assertEqual(off.stdout, "")
        bg = self._run(json.dumps({"tool_name": "Bash", "tool_input": {"command": "pnpm test", "run_in_background": True}}))
        self.assertEqual(bg.stdout, "")


class Summary(unittest.TestCase):
    def run_sh(self, *cmd):
        d = tempfile.mkdtemp()
        r = subprocess.run(
            [str(ORG / "quiet.sh"), *cmd], capture_output=True, text=True,
            env=dict(os.environ, AC_QUIET_DIR=d),
        )
        return r, d

    def test_exit_code_and_log_kept(self):
        r, d = self.run_sh("sh", "-c", "echo hello; seq 1 50 >&2; exit 3")
        self.assertEqual(r.returncode, 3)
        self.assertIn("FAIL exit=3", r.stdout)
        self.assertNotIn("\n20\n", r.stdout)
        self.assertIn("\n50\n", r.stdout)
        logs = list(pathlib.Path(d).glob("run-*.log"))
        self.assertEqual(len(logs), 1)
        self.assertIn("hello", logs[0].read_text())

    def test_jest_failure_summary(self):
        script = (
            "printf 'FAIL src/a.spec.ts\\n  ● Cart › adds item\\n\\n    expect(received).toBe(2)\\n\\n"
            "Test Suites: 1 failed, 2 passed, 3 total\\nTests:       1 failed, 9 passed, 10 total\\n'; exit 1"
        )
        r, _ = self.run_sh("sh", "-c", script)
        self.assertIn("Tests:       1 failed, 9 passed, 10 total", r.stdout)
        self.assertIn("● Cart › adds item", r.stdout)
        self.assertIn("expect(received).toBe(2)", r.stdout)

    def test_jest_failure_without_items_shows_tail_and_masks_env(self):
        script = "echo 'coverage threshold not met'; printf 'Test Suites: 1 passed, 1 total\\nTests: 3 passed, 3 total\\n'; exit 1"
        r, _ = self.run_sh("sh", "-c", script + " # TOKEN=abc123")
        self.assertIn("coverage threshold not met", r.stdout)
        self.assertNotIn("abc123", r.stdout)

    def test_tsc_and_pass(self):
        r, _ = self.run_sh("sh", "-c", "echo \"a.ts(1,2): error TS2322: bad\"; exit 2")
        self.assertIn("tsc: 1 error(s)", r.stdout)
        ok, _ = self.run_sh("true")
        self.assertIn("PASS exit=0", ok.stdout)


if __name__ == "__main__":
    unittest.main()
