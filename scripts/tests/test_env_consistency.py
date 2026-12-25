"""B183-05: deploy artifacts consistency. Compose files validate, the .env
examples cover every variable of docs/operations/env-reference.md and
scripts/ops/preflight.py, no variable read in code is missing from the docs,
and secrets are never given a default."""
import os
import pathlib
import re
import shutil
import subprocess
import sys
import unittest

ROOT = pathlib.Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts" / "ops"))
import env_reference  # noqa: E402
import preflight  # noqa: E402

EXAMPLES = [ROOT / "apps/backend/.env.example", ROOT / "apps/storefront/.env.example"]
NAME = re.compile(r"^\s*#?\s*([A-Z][A-Z0-9_]{2,})\s*=(.*)$", re.M)
SECRET = re.compile(r"(SECRET|TOKEN|PASSWORD|API_KEY|HASH_KEY|ENCRYPTION_KEY)")
# Names that look like secrets but are not (rate limit counters, public values).
NOT_SECRET = re.compile(r"(RATE_LIMIT|PUBLISHABLE|LEGAL_SELLER_KEY)")
PLACEHOLDER = re.compile(r"^(|replace-with-[a-z-]+|pk_replace_me|<[^>]*>)$")


def example_vars():
    out = {}
    for f in EXAMPLES:
        for m in NAME.finditer(f.read_text(encoding="utf-8")):
            out.setdefault(m.group(1), []).append(m.group(2).strip())
    return out


def is_secret(n):
    return bool(SECRET.search(n)) and not NOT_SECRET.search(n)


class EnvExamplesTest(unittest.TestCase):
    def test_examples_cover_every_documented_variable(self):
        ex = example_vars()
        missing = sorted(n for n in env_reference.documented() if n not in ex)
        # documented names that are not variables (kept explicit, none today)
        self.assertEqual(missing, [], "add these to apps/*/.env.example (commented if optional)")

    def test_examples_cover_every_preflight_variable(self):
        ex = example_vars()
        missing = sorted(s[0] for s in preflight.SPECS if s[0] not in ex)
        self.assertEqual(missing, [])

    def test_docs_cover_every_preflight_and_example_variable(self):
        doc = env_reference.documented()
        names = {s[0] for s in preflight.SPECS} | set(example_vars())
        self.assertEqual(sorted(n for n in names if n not in doc), [])

    def test_every_variable_read_in_code_is_documented_and_in_the_example(self):
        self.assertEqual(env_reference.missing(), [])
        ex = example_vars()
        self.assertEqual(sorted(n for n in env_reference.used() if n not in ex), [])

    def test_example_secrets_hold_no_real_looking_value(self):
        for n, vals in example_vars().items():
            if is_secret(n):
                for v in vals:
                    self.assertRegex(v, PLACEHOLDER, f"{n} in .env.example must be empty or a placeholder")

    def test_preflight_secret_kinds_are_not_defaulted_in_examples(self):
        ex = example_vars()
        for name, kind, *_ in preflight.SPECS:
            if kind in ("secret", "secret16", "stripe", "webhook"):
                for v in ex.get(name, []):
                    self.assertRegex(v, PLACEHOLDER, name)
                    self.assertIsNone(preflight.LIVE_KEY_RE.search(v))


class SecretsNeverDefaultedTest(unittest.TestCase):
    def test_source_gives_no_secret_a_literal_fallback(self):
        pat = re.compile(
            r"env(?:\.([A-Z][A-Z0-9_]+)|\[\s*[\"']([A-Z][A-Z0-9_]+)[\"']\s*\])\s*(?:\?\?|\|\|)\s*[\"'`]([^\"'`]+)[\"'`]"
        )
        bad = []
        for base in env_reference.SCAN:
            for f in env_reference.files(base):
                for m in pat.finditer(f.read_text(encoding="utf-8", errors="ignore")):
                    n = m.group(1) or m.group(2)
                    if is_secret(n):
                        bad.append(f"{n} in {f.relative_to(ROOT)}")
        self.assertEqual(bad, [])

    def test_compose_files_default_no_secret(self):
        for f in ("docker-compose.staging.yml",):
            text = (ROOT / f).read_text(encoding="utf-8")
            for m in re.finditer(r"\$\{([A-Z][A-Z0-9_]*):?-([^}]*)\}", text):
                self.assertFalse(is_secret(m.group(1)), f"{f}: {m.group(1)} has a default")
            # secret-looking env keys must come from a secret file or variable
            for m in re.finditer(r"^\s+([A-Z][A-Z0-9_]*(?:SECRET|TOKEN|PASSWORD)[A-Z0-9_]*):\s*(\S.*)$", text, re.M):
                self.assertTrue(
                    m.group(1).endswith("_FILE") or m.group(2).startswith("${") or m.group(2).startswith("/run/secrets"),
                    f"{f}: {m.group(1)} is set to a literal",
                )


class ComposeValidatesTest(unittest.TestCase):
    def _config(self, name, env):
        import tempfile
        if not shutil.which("docker") or subprocess.run(
            ["docker", "compose", "version"], capture_output=True
        ).returncode:
            self.skipTest("docker compose not available")
        # Render a copy in a scratch dir with empty stand-ins for the files the
        # owner creates on the host (env_file, secrets); the repo stays clean.
        with tempfile.TemporaryDirectory() as d:
            text = (ROOT / name).read_text(encoding="utf-8")
            (pathlib.Path(d) / name).write_text(text, encoding="utf-8")
            for f in re.findall(r"^\s*(?:-\s*|file:\s*|env_file:\s*)(\./[\w./-]+\.(?:env|txt))\s*$", text, re.M):
                t = pathlib.Path(d) / f
                t.parent.mkdir(parents=True, exist_ok=True)
                t.touch()
            (pathlib.Path(d) / "staging.env").touch()
            r = subprocess.run(
                ["docker", "compose", "-f", str(pathlib.Path(d) / name), "config", "--quiet"],
                capture_output=True, text=True, env={**os.environ, **env}, cwd=d,
            )
        self.assertEqual(r.returncode, 0, r.stderr[-600:])

    def test_local_compose_config(self):
        self._config("docker-compose.yml", {})

    def test_staging_compose_config(self):
        # Required-variable guards (`${X:?}`) get a throw-away value of the
        # right shape, only to render the file; nothing here is a secret.
        text = (ROOT / "docker-compose.staging.yml").read_text(encoding="utf-8")
        env = {n: "x" for n in re.findall(r"\$\{([A-Z][A-Z0-9_]*):\?", text)}
        self._config("docker-compose.staging.yml", env)


if __name__ == "__main__":
    unittest.main()
