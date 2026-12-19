"""Tests for scripts/ops/stripe_account_check.py (B174-04) against a local fake Stripe
that replays JSON fixtures (shapes follow the Stripe API reference: account, payment
method configurations, webhook endpoints; UNVERIFIED against a live account)."""
import contextlib, io, json, os, sys, threading, unittest
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / "ops"))
import stripe_account_check as sac  # noqa: E402

FIX = HERE / "fixtures" / "stripe_account"
KEY = "rk_test_" + "fixture" * 4


def load(n):
    return json.loads((FIX / f"{n}.json").read_text())


class Fake:
    def __init__(self, account, pmc, hooks, codes=None):
        self.routes = {"/v1/account": account, "/v1/payment_method_configurations": pmc, "/v1/webhook_endpoints": hooks}
        self.codes, self.seen = codes or {}, []
        outer = self

        class H(BaseHTTPRequestHandler):
            def log_message(self, *a): pass
            def do_GET(self):
                path = self.path.split("?")[0]
                outer.seen.append(("GET", path, self.headers.get("Authorization")))
                code = outer.codes.get(path, 200)
                body = json.dumps(outer.routes[path] if code == 200 else {"error": {"message": "permission"}}).encode()
                self.send_response(code); self.send_header("Content-Type", "application/json"); self.end_headers(); self.wfile.write(body)
            def _no(self):
                outer.seen.append((self.command, self.path, None)); self.send_response(405); self.end_headers()
            do_POST = do_DELETE = do_PUT = _no

        self.srv = HTTPServer(("127.0.0.1", 0), H)
        self.url = f"http://127.0.0.1:{self.srv.server_port}"
        threading.Thread(target=self.srv.serve_forever, daemon=True).start()

    def close(self):
        self.srv.shutdown(); self.srv.server_close()


def run(fake, backend="https://api.example.test"):
    rows = sac.run_checks(sac.Stripe(KEY, fake.url), "test", backend, sac.DEFAULT_METHODS)
    return {r["check"]: r["status"] for r in rows}, rows


class Check(unittest.TestCase):
    def test_good_account_has_no_missing(self):
        f = Fake(load("account_good"), load("pmc_good"), load("webhooks_good"))
        try:
            st, _ = run(f)
        finally:
            f.close()
        self.assertNotIn("MISSING", st.values(), st)
        self.assertEqual(st["radar_defaults"], "MANUAL")

    def test_bad_account_reports_each_gap(self):
        f = Fake(load("account_bad"), load("pmc_bad"), load("webhooks_bad"))
        try:
            st, rows = run(f)
        finally:
            f.close()
        for k in ("payouts_enabled", "requirements_due", "statement_descriptor", "branding", "payout_schedule",
                  "country_currency", "payment_method_ideal", "payment_method_sepa_debit", "webhook_events"):
            self.assertEqual(st[k], "MISSING", k)
        self.assertEqual(st["payment_method_card"], "OK")
        self.assertTrue(all(r["fix"] for r in rows if r["status"] == "MISSING"))

    def test_only_get_requests_and_key_never_in_output(self):
        f = Fake(load("account_good"), load("pmc_good"), load("webhooks_good"))
        try:
            _, rows = run(f)
        finally:
            f.close()
        self.assertTrue(f.seen and all(m == "GET" for m, _, _ in f.seen))
        self.assertNotIn(KEY, sac.render(rows))

    def test_missing_permission_is_unknown_not_ok(self):
        f = Fake(load("account_good"), load("pmc_good"), load("webhooks_good"), codes={"/v1/webhook_endpoints": 403})
        try:
            st, _ = run(f)
        finally:
            f.close()
        self.assertEqual(st["webhook_endpoint"], "UNKNOWN")

    def test_no_endpoint_for_backend_is_missing(self):
        f = Fake(load("account_good"), load("pmc_good"), {"data": []})
        try:
            st, _ = run(f)
        finally:
            f.close()
        self.assertEqual(st["webhook_endpoint"], "MISSING")

    def test_key_rules(self):
        with self.assertRaises(sac.Refused):
            sac.check_key("sk_test_" + "x" * 30, False)
        with self.assertRaises(sac.Refused):
            sac.check_key("rk_live_" + "x" * 30, False)
        self.assertEqual(sac.check_key("rk_live_" + "x" * 30, True), "live")
        self.assertEqual(sac.check_key(KEY, False), "test")

    def test_main_exit_codes(self):
        f = Fake(load("account_bad"), load("pmc_bad"), load("webhooks_bad"))
        try:
            env = {sac.KEY_ENV: KEY}
            with unittest.mock.patch.dict(os.environ, env), unittest.mock.patch.object(sac, "API_BASE", f.url):
                real = sac.Stripe
                with unittest.mock.patch.object(sac, "Stripe", lambda k: real(k, f.url)):
                    with contextlib.redirect_stdout(io.StringIO()):
                        self.assertEqual(sac.main(["--backend-url", "https://api.example.test"]), 1)
            with unittest.mock.patch.dict(os.environ, {sac.KEY_ENV: "sk_test_" + "x" * 30}), contextlib.redirect_stderr(io.StringIO()):
                self.assertEqual(sac.main([]), 2)
            with unittest.mock.patch.dict(os.environ, {}, clear=True), contextlib.redirect_stderr(io.StringIO()):
                self.assertEqual(sac.main([]), 2)
        finally:
            f.close()

    def test_webhook_path_read_from_source(self):
        self.assertTrue(sac.webhook_path().startswith("/hooks/"))


import unittest.mock  # noqa: E402

if __name__ == "__main__":
    unittest.main()
