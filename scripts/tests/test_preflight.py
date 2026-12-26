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
    env["REDIS_URL"] = "redis://cache.internal:6379"
    env["MEDUSA_WORKER_MODE"] = "shared"
    env["MAIL_TRANSPORT"] = "smtp"
    env["STRIPE_TEST_SECRET_KEY"] = "sk_test_" + "a1B2c3D4e5F6g7H8i9J0"
    env["STRIPE_WEBHOOK_SECRET"] = "whsec_" + "a1B2c3D4e5F6g7H8i9J0"
    del env["STRIPE_WEBHOOK_SECRET_PREVIOUS"]  # optional, only during a rotation
    env["SMTP_HOST"] = "smtp.mail.example.net"
    env["SMTP_PORT"] = "587"
    env["DATA_RETENTION"] = "dry"
    for n in pf.SENDER_VARS:
        env[n] = "Shop <hello@mail.realshop.nl>"
    return env


def statuses(rows):
    return {n: s for s, n, _m in rows}


class PreflightTest(unittest.TestCase):
    def test_seller_country_and_dropship_transport(self):
        # B178-02: seller country is required and must be an EU member state.
        env = good_env()
        del env["LEGAL_SELLER_COUNTRY"]
        self.assertEqual(statuses(pf.check_all(env))["LEGAL_SELLER_COUNTRY"], "BLOCK")
        env["LEGAL_SELLER_COUNTRY"] = "GB"
        self.assertEqual(statuses(pf.check_all(env))["LEGAL_SELLER_COUNTRY"], "BLOCK")
        env = good_env()
        env.pop("DROPSHIP_TRANSPORT_BY", None)
        env["SUPPLIER_DISPATCH_COUNTRIES"] = "sup_a=DE"
        self.assertEqual(statuses(pf.check_all(env))["DROPSHIP_TRANSPORT_BY"], "WARN")
        env["DROPSHIP_TRANSPORT_BY"] = "supplier"
        self.assertEqual(statuses(pf.check_all(env))["DROPSHIP_TRANSPORT_BY"], "OK")
        env["DROPSHIP_TRANSPORT_BY"] = "both"
        self.assertEqual(statuses(pf.check_all(env))["DROPSHIP_TRANSPORT_BY"], "BLOCK")

    def test_parse_env(self):
        env = pf.parse_env("# c\nexport A=1\nB='x y'\nC=\"z\"\nD=v # note\nbad line\n")
        self.assertEqual(env, {"A": "1", "B": "x y", "C": "z", "D": "v"})

    def test_good_env_has_no_block(self):
        rows = pf.check_all(good_env())
        self.assertEqual([r for r in rows if r[0] == "BLOCK"], [])

    def test_mail_transport_matches_runtime_values(self):
        for ok in ("smtp", "noop"):
            env = good_env()
            env["MAIL_TRANSPORT"] = ok
            self.assertNotEqual(statuses(pf.check_all(env))["MAIL_TRANSPORT"], "BLOCK")
        self.assertEqual(statuses(pf.check_all({**good_env(), "MAIL_TRANSPORT": "noop"}))["MAIL_TRANSPORT"], "WARN")
        for bad in ("log", "off", "memory"):
            env = good_env()
            env["MAIL_TRANSPORT"] = bad
            self.assertEqual(statuses(pf.check_all(env))["MAIL_TRANSPORT"], "BLOCK")

    def test_production_blocks_placeholder_mail_sender(self):
        for bad in ("TEST <no-reply@example.invalid>", "ops@shop.example.net", "a@localhost",
                    "hello@x.test", "CHANGEME", "not-an-address", "your-address@realshop.nl"):
            for var in pf.SENDER_VARS:
                env = good_env()
                env[var] = bad
                rows = pf.check_all(env)
                self.assertIn(("BLOCK", var), [(s, n) for s, n, _m in rows], (var, bad))
                self.assertFalse(any(bad in m for _s, _n, m in rows))  # value never echoed
        self.assertNotIn("BLOCK", statuses(pf.check_all(good_env())).values())

    def test_mail_sender_placeholder_ignored_outside_production(self):
        env = good_env()
        env["NODE_ENV"] = "development"
        env["MAIL_FROM"] = "TEST <no-reply@example.invalid>"
        self.assertNotIn("MAIL_FROM", [n for s, n, _m in pf.check_all(env) if s == "BLOCK"])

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

    def test_live_policy_vars_warn_no_effect(self):
        env = good_env()
        env["AC_ALLOW_LIVE_PAYMENTS"] = "true"
        env["AC_LIVE_PAYMENT_STORES"] = "acstore_1"
        st = statuses(pf.check_all(env))
        self.assertEqual(st["AC_ALLOW_LIVE_PAYMENTS"], "WARN")
        self.assertEqual(st["AC_LIVE_PAYMENT_STORES"], "WARN")
        env["STRIPE_PUBLISHABLE_KEY"] = "pk_" + "live_" + "abcdefghijklmnop"
        self.assertEqual(statuses(pf.check_all(env, True))["STRIPE_PUBLISHABLE_KEY"], "BLOCK")

    def test_live_stripe_key_blocks_unless_owner_approved(self):
        env = good_env()
        env["STRIPE_TEST_SECRET_KEY"] = "sk_live_" + "a1B2c3D4e5F6g7H8i9J0"
        self.assertEqual(statuses(pf.check_all(env))["STRIPE_TEST_SECRET_KEY"], "BLOCK")
        # B119-10: owner approval no longer downgrades; the backend refuses live keys.
        self.assertEqual(statuses(pf.check_all(env, True))["STRIPE_TEST_SECRET_KEY"], "BLOCK")
        env2 = good_env()
        env2["OTHER"] = "rk_live_abcdefghijklmnop"
        self.assertEqual(statuses(pf.check_all(env2))["OTHER"], "BLOCK")

    def test_webhook_secret_rotation_rollover(self):
        env = good_env()
        env["STRIPE_WEBHOOK_SECRET_PREVIOUS"] = "whsec_" + "Z9y8X7w6V5u4T3s2R1q0"
        self.assertEqual(statuses(pf.check_all(env))["STRIPE_WEBHOOK_SECRET_PREVIOUS"], "OK")
        env["STRIPE_WEBHOOK_SECRET_PREVIOUS"] = env["STRIPE_WEBHOOK_SECRET"]
        self.assertEqual(statuses(pf.check_all(env))["STRIPE_WEBHOOK_SECRET_PREVIOUS"], "WARN")
        env["STRIPE_WEBHOOK_SECRET_PREVIOUS"] = "not-a-secret"
        self.assertEqual(statuses(pf.check_all(env))["STRIPE_WEBHOOK_SECRET_PREVIOUS"], "BLOCK")

    def test_order_link_previous_equal_to_current_blocks(self):
        env = good_env()
        env["ORDER_LINK_SECRET_PREVIOUS"] = env["ORDER_LINK_SECRET"]
        self.assertTrue(any(s == "BLOCK" and "ORDER_LINK_SECRET" in n for s, n, _ in pf.check_all(env)))

    def test_gpsr_gate_off_blocks(self):
        for name in ("CATALOGUE_GPSR_REQUIRED", "STOREFRONT_GPSR_REQUIRED"):
            env = good_env()
            env.pop(name, None)
            self.assertNotIn("BLOCK", [s for s, n, _m in pf.check_all(env) if n == name])
            env[name] = "0"
            self.assertEqual(statuses(pf.check_all(env))[name], "BLOCK")
            env[name] = "1"
            self.assertEqual(statuses(pf.check_all(env))[name], "OK")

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

    def test_worker_mode_warnings_name_the_topology(self):
        """B171-04: server needs a worker instance; shared is not the production layout."""
        for mode, text in (("server", "separate worker"), ("shared", "one server and one worker")):
            env = good_env()
            env["MEDUSA_WORKER_MODE"] = mode
            rows = [r for r in pf.check_all(env) if r[1] == "MEDUSA_WORKER_MODE"]
            self.assertEqual(rows[0][0], "WARN")
            self.assertIn(text, rows[0][2])
        env = good_env()
        env["MEDUSA_WORKER_MODE"] = "worker"
        rows = [r for r in pf.check_all(env) if r[1] == "MEDUSA_WORKER_MODE"]
        self.assertEqual(rows[0][0], "OK")

    def test_parse_quotes_and_comments(self):
        env = pf.parse_env('A="short" # c\nB=v\t# c\nC="unterminated\nD=a=b\r\nexport\tE=1\nF=1\nF=2\n')
        self.assertEqual(env["A"], "short")
        self.assertEqual(env["B"], "v")
        self.assertEqual(env["C"], "unterminated")
        self.assertEqual(env["D"], "a=b")
        self.assertEqual(env["E"], "1")
        self.assertEqual(env["F"], "2")
        self.assertEqual(pf.parse_env("\ufeffK=1")["K"], "1")

    def test_quoted_weak_secret_with_comment_blocks(self):
        env = good_env()
        env.update(pf.parse_env('JWT_SECRET="short" # ' + "x" * 40))
        self.assertEqual(statuses(pf.check_all(env))["JWT_SECRET"], "BLOCK")

    def test_bad_bytes_and_directory_exit_2(self):
        with tempfile.TemporaryDirectory() as d:
            f = Path(d) / "bad.env"
            f.write_bytes(b"A=\xff\xfe\n")
            err = io.StringIO()
            with contextlib.redirect_stderr(err):
                self.assertEqual(pf.main([str(f)]), 2)
                self.assertEqual(pf.main([d]), 2)
            self.assertNotIn("0xff", err.getvalue())

    def test_jobs_report_hides_invalid_switch_value(self):
        env = good_env()
        env["DATA_RETENTION"] = "sk_live_CANARYCANARYCANARY"
        out = "\n".join(pf.jobs_report(env))
        self.assertNotIn("CANARY", out)
        self.assertIn("DATA_RETENTION=invalid", out)

    def test_db_urls(self):
        for bad in ("garbage", "http://x"):
            env = good_env()
            env["DATABASE_URL"] = bad
            self.assertEqual(statuses(pf.check_all(env))["DATABASE_URL"], "BLOCK")
        for local in ("postgres://u:p@[::1]:5432/d", "redis://0.0.0.0:6379", "redis://localhost"):
            env = good_env()
            env["REDIS_URL"] = local
            if local.startswith("postgres"):
                env["DATABASE_URL"] = local
            st = statuses(pf.check_all(env))
            self.assertEqual(st["REDIS_URL" if local.startswith("redis") else "DATABASE_URL"], "WARN")

    def test_live_key_embedded_anywhere(self):
        env = good_env()
        env["SOMETHING"] = "Bearer sk_live_abcdefghijklmnop"
        env["OTHER"] = '{"k":"pk_live_abc"}'
        st = statuses(pf.check_all(env))
        self.assertEqual(st["SOMETHING"], "BLOCK")
        self.assertEqual(st["OTHER"], "BLOCK")

    def test_number_unicode_and_indexing_without_url(self):
        env = good_env()
        env["TRUSTED_PROXY_HOPS"] = "\u0661"
        del env["STOREFRONT_SITE_URL"]
        env["STOREFRONT_INDEXING"] = "on"
        st = statuses(pf.check_all(env))
        self.assertEqual(st["TRUSTED_PROXY_HOPS"], "BLOCK")
        self.assertEqual(st["STOREFRONT_INDEXING"], "BLOCK")

    def test_jobs_table_matches_jobs_directory(self):
        files = {f.stem for f in (ROOT / "apps/backend/src/jobs").glob("*.ts")}
        self.assertEqual({j[0] for j in pf.JOBS} - files, set())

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

    def test_supplier_credentials_warn_never_block(self):
        pw = "Xq7" + "Lm2Zp8Vb4Nc"  # fake, built by concatenation
        env = {"SUPPLIER_ACME_LAUNCH__API_KEY": pw, "SUPPLIER_OTHER__TOKEN": "", "SUPPLIER_FEED_DIR": "/x"}
        rows = pf.supplier_rows(env, ["acme-launch", "missing-one"])
        d = {r[1]: r[0] for r in rows}
        self.assertEqual(d["SUPPLIER_ACME_LAUNCH__API_KEY"], "OK")
        self.assertEqual(d["SUPPLIER_OTHER__TOKEN"], "WARN")
        self.assertEqual(d["SUPPLIER_MISSING_ONE__<NAME>"], "WARN")
        self.assertNotIn("SUPPLIER_FEED_DIR", d)
        self.assertEqual({r[0] for r in rows} - {"OK", "WARN"}, set())
        self.assertEqual(pf.supplier_rows({"SUPPLIER_A__K": "changeme"}, [])[0][0], "WARN")
        self.assertFalse(any(pw in r[2] for r in rows))


if __name__ == "__main__":
    unittest.main()
