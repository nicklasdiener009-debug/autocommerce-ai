"""Unit tests for scripts/ops/preflight.py (AG-015-22)."""

import contextlib
import io
import re
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent.parent
sys.path.insert(0, str(ROOT / "scripts" / "ops"))

import preflight as pf  # noqa: E402


def good_env() -> dict[str, str]:
    env = {}
    for i, (name, kind, req, extra, _n) in enumerate(pf.SPECS):
        if kind == "secret" or kind == "secret16":
            env[name] = f"{name[:3]}K9x{i:02d}Qw7Lm2Zp8Vb4Nc6Jd1Hs5Tf3Ga0Re"[:40] + str(i) * 3
        elif kind == "url":
            env[name] = "https://shop.example.net" if "CORS" in name or "STOREFRONT" in name else "postgres://u:p@db.internal:5432/ac"
        elif kind == "enum":
            env[name] = extra[0]
        elif kind == "number":
            env[name] = "1"
        else:
            env[name] = "ops@shop.example.net"
    env["MEDUSA_WORKER_MODE"] = "shared"
    env["MAIL_TRANSPORT"] = "smtp"
    env["STRIPE_TEST_SECRET_KEY"] = "sk_test_" + "a1B2c3D4e5F6g7H8i9J0"
    env["STRIPE_WEBHOOK_SECRET"] = "whsec_" + "a1B2c3D4e5F6g7H8i9J0"
    env["SMTP_HOST"] = "smtp.mail.example.net"
    env["SMTP_PORT"] = "587"
    env["DATA_RETENTION"] = "dry"
    return env


def statuses(rows):
    return {n: s for s, n, _m in rows}


class PreflightTest(unittest.TestCase):
    def test_parse_env(self):
        env = pf.parse_env("# c\nexport A=1\nB='x y'\nC=\"z\"\nD=v # note\nbad line\n")
        self.assertEqual(env, {"A": "1", "B": "x y", "C": "z", "D": "v"})

    def test_good_env_has_no_block(self):
        rows = pf.check_all(good_env())
        self.assertEqual([r for r in rows if r[0] == "BLOCK"], [])

    def test_missing_secret_blocks(self):
        env = good_env()
        del env["CHECKOUT_RETURN_SECRET"]
        self.assertEqual(statuses(pf.check_all(env))["CHECKOUT_RETURN_SECRET"], "BLOCK")

    def test_weak_secret_blocks(self):
        env = good_env()
        env["LOG_HASH_SECRET"] = "short"
        env["PII_HASH_SECRET"] = "changeme" * 6
        st = statuses(pf.check_all(env))
        self.assertEqual(st["LOG_HASH_SECRET"], "BLOCK")
        self.assertEqual(st["PII_HASH_SECRET"], "BLOCK")

    def test_reused_secret_blocks(self):
        env = good_env()
        env["LOG_HASH_SECRET"] = env["PII_HASH_SECRET"]
        self.assertTrue(any(s == "BLOCK" and "LOG_HASH_SECRET" in n and "same value" in m
                            for s, n, m in pf.check_all(env)))

    def test_live_stripe_key_blocks_unless_owner_approved(self):
        env = good_env()
        env["STRIPE_TEST_SECRET_KEY"] = "sk_live_" + "a1B2c3D4e5F6g7H8i9J0"
        self.assertEqual(statuses(pf.check_all(env))["STRIPE_TEST_SECRET_KEY"], "BLOCK")
        self.assertEqual(statuses(pf.check_all(env, True))["STRIPE_TEST_SECRET_KEY"], "WARN")
        env2 = good_env()
        env2["OTHER"] = "rk_live_abcdefghijklmnop"
        self.assertEqual(statuses(pf.check_all(env2))["OTHER"], "BLOCK")

    def test_smtp_needs_host(self):
        env = good_env()
        del env["SMTP_HOST"]
        self.assertEqual(statuses(pf.check_all(env))["SMTP_HOST"], "BLOCK")

    def test_bad_switch_value_and_http_cors(self):
        env = good_env()
        env["DATA_RETENTION"] = "maybe"
        env["STORE_CORS"] = "http://shop.example.net"
        st = statuses(pf.check_all(env))
        self.assertEqual(st["DATA_RETENTION"], "BLOCK")
        self.assertEqual(st["STORE_CORS"], "BLOCK")

    def test_jobs_report(self):
        env = good_env()
        out = "\n".join(pf.jobs_report(env))
        self.assertRegex(out, r"NO\s+commerce-ceo-cycles")
        self.assertRegex(out, r"YES\s+notification-retries")
        self.assertRegex(out, r"DRY\s+data-retention")
        env["COMMERCE_CEO_SCHEDULE"] = "on"
        env["MEDUSA_WORKER_MODE"] = "server"
        out = "\n".join(pf.jobs_report(env))
        self.assertNotIn("YES", out)

    def test_main_never_prints_values_and_exit_codes(self):
        env = good_env()
        env["JWT_SECRET"] = "tooshort-VALUE-CANARY"
        with tempfile.TemporaryDirectory() as d:
            f = Path(d) / "e.env"
            f.write_text("\n".join(f"{k}={v}" for k, v in env.items()))
            buf = io.StringIO()
            with contextlib.redirect_stdout(buf):
                code = pf.main([str(f)])
            self.assertEqual(code, 1)
            out = buf.getvalue()
            enum_names = {sp[0] for sp in pf.SPECS if sp[1] == "enum"}
            for k, v in env.items():
                if k not in enum_names and len(v) >= 12:  # allow-listed switch values are printed on purpose
                    self.assertNotIn(v, out)
            self.assertIn("NOT READY", out)
            with contextlib.redirect_stderr(io.StringIO()):
                self.assertEqual(pf.main([str(Path(d) / "missing")]), 2)

    def test_every_env_name_read_on_main_is_listed(self):
        src = ROOT / "apps" / "backend" / "src"
        names = set()
        for f in list(src.rglob("*.ts")) + [ROOT / "apps" / "backend" / "medusa-config.ts"]:
            if "__tests__" in f.parts or not f.exists():
                continue
            names |= set(re.findall(r"process\.env\.([A-Z][A-Z0-9_]+)", f.read_text(encoding="utf-8")))
        known = {s[0] for s in pf.SPECS} | pf.IGNORED
        self.assertEqual(sorted(names - known), [], "add to SPECS or IGNORED in preflight.py")


if __name__ == "__main__":
    unittest.main()
