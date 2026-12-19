"""Tests for scripts/ops/go_live_check.py (B162-06). Local fakes only; no Stripe, no live system."""
import contextlib
import datetime as dt
import io
import json
import os
import sys
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "ops"))
sys.path.insert(0, str(Path(__file__).resolve().parent))
import go_live_check as glc  # noqa: E402
from test_stripe_webhook_setup import TEST_KEY, FakeStripe  # noqa: E402
import stripe_webhook_setup as sws  # noqa: E402

import launch_probe  # noqa: E402


def glc_probe_jobs():
    return list(launch_probe.JOB_MAX_AGE)


NOW = dt.datetime(2026, 12, 19, 2, 0, tzinfo=dt.timezone.utc)


class FakeBackend:
    def __init__(self, exceptions=None, alerts=0, health=200, stores=None):
        self.exceptions = exceptions or {}
        self.stores = [{"id": "acstore_a"}, {"id": "acstore_b"}] if stores is None else stores
        self.raw = {}
        self.alerts = alerts
        self.health = health
        self.paths = []
        fake = self

        class H(BaseHTTPRequestHandler):
            def log_message(self, *a):
                pass

            def _send(self, code, body):
                raw = json.dumps(body).encode()
                self.send_response(code)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(raw)))
                self.end_headers()
                self.wfile.write(raw)

            def do_POST(self):
                n = int(self.headers.get("Content-Length", 0))
                b = json.loads(self.rfile.read(n) or b"{}")
                fake.paths.append(("POST", self.path))
                if self.path == "/auth/user/emailpass" and b.get("password") == "pw":
                    return self._send(200, {"token": "t0k"})
                self._send(401, {})

            def do_GET(self):
                fake.paths.append(("GET", self.path))
                if self.path == "/health":
                    return self._send(fake.health, {})
                if self.headers.get("Authorization") != "Bearer t0k":
                    return self._send(401, {})
                for prefix, body in fake.raw.items():
                    if self.path.startswith(prefix):
                        return self._send(200, body)
                if self.path == "/admin/ac/stores":
                    return self._send(200, {"stores": fake.stores})
                if self.path.startswith("/admin/ac/exceptions"):
                    q = dict(kv.split("=", 1) for kv in self.path.split("?", 1)[1].split("&"))
                    n = fake.exceptions.get((q["kind"], q["status"]), fake.exceptions.get(q["kind"], 0)
                                            if q["status"] == "open" else 0)
                    return self._send(200, {"count": n, "exceptions": []})
                if self.path == "/admin/ac/alerts":
                    return self._send(200, {"count": fake.alerts, "alerts": []})
                self._send(404, {})

        self.server = HTTPServer(("127.0.0.1", 0), H)
        self.base = f"http://127.0.0.1:{self.server.server_address[1]}"
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def backend(self):
        be = glc.Backend(self.base)
        assert be.login("o@x.test", "pw")
        return be

    def close(self):
        self.server.shutdown()
        self.server.server_close()


class Tmp(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.dir = Path(self.tmp.name)

    def tearDown(self):
        self.tmp.cleanup()


class BackendGatesTest(Tmp):
    def test_recon_go_when_no_open_money_exceptions(self):
        fb = FakeBackend()
        try:
            g = glc.gate_ledger_recon(fb.backend())
            self.assertTrue(g.go, g)
            # 2 stores x 3 money kinds x 3 unresolved statuses
            self.assertEqual(sum(1 for m, p in fb.paths if "exceptions" in p), 18)
        finally:
            fb.close()

    def test_recon_nogo_counts_across_stores(self):
        fb = FakeBackend(exceptions={"reconciliation_discrepancy": 2})
        try:
            g = glc.gate_ledger_recon(fb.backend())
            self.assertFalse(g.go)
            self.assertIn("reconciliation_discrepancy=4", g.detail)
            self.assertTrue(g.fix)
        finally:
            fb.close()

    def test_recon_in_progress_and_waiting_approval_are_unresolved(self):
        # IR-189 M1
        for status in ("in_progress", "waiting_approval"):
            fb = FakeBackend(exceptions={("refund_failed", status): 1})
            try:
                g = glc.gate_ledger_recon(fb.backend())
                self.assertFalse(g.go, status)
                self.assertIn("refund_failed=2", g.detail)
            finally:
                fb.close()

    def test_recon_unreadable_or_no_stores_is_nogo(self):
        # IR-189 M2
        cases = [
            ({"/admin/ac/exceptions": {"exceptions": []}}, None, "unreadable"),
            ({"/admin/ac/exceptions": {"count": "0"}}, None, "unreadable"),
            ({"/admin/ac/exceptions": {"count": True}}, None, "unreadable"),
            ({"/admin/ac/stores": {"items": []}}, None, "unreadable"),
            ({"/admin/ac/stores": {"stores": [{"name": "x"}]}}, None, "unreadable"),
            ({}, [], "no stores"),
        ]
        for raw, stores, want in cases:
            fb = FakeBackend(stores=stores)
            fb.raw = raw
            try:
                g = glc.gate_ledger_recon(fb.backend())
                self.assertFalse(g.go, raw)
                self.assertIn(want, g.detail)
            finally:
                fb.close()

    def test_alerts_unreadable_count_is_nogo(self):
        fb = FakeBackend()
        fb.raw = {"/admin/ac/alerts": {"alerts": []}}
        try:
            g = glc.gate_alerts(fb.backend(), None, self.dir)
            self.assertFalse(g.go)
            self.assertIn("unreadable", g.detail)
        finally:
            fb.close()

    def test_backend_gates_nogo_without_login(self):
        self.assertFalse(glc.gate_ledger_recon(None).go)
        self.assertFalse(glc.gate_alerts(None, None, self.dir).go)

    def test_alerts(self):
        fb = FakeBackend(alerts=1)
        try:
            jobs = [f"{j}=1" for j in glc_probe_jobs()]
            log = self.dir / "app.log"
            log.write_text("[checkout] start.created x=1\n")
            self.assertFalse(glc.gate_alerts(fb.backend(), log, self.dir, jobs).go)
            fb.alerts = 0
            # IR-189 M3: no backend log is NO-GO, also when stated explicitly
            g = glc.gate_alerts(fb.backend(), None, self.dir, jobs)
            self.assertFalse(g.go)
            self.assertIn("--backend-log", g.fix)
            g = glc.gate_alerts(fb.backend(), None, self.dir, jobs, no_backend_log=True)
            self.assertFalse(g.go)
            self.assertIn("--no-backend-log", g.detail)
            # IR-189 M3: every runbook job needs its last-run age
            g = glc.gate_alerts(fb.backend(), log, self.dir, jobs[:1])
            self.assertFalse(g.go)
            self.assertIn("no last-run age", g.detail)
            log.write_text("[stripe-webhook] payment.orphaned id=1\n")
            g = glc.gate_alerts(fb.backend(), log, self.dir, jobs)
            self.assertFalse(g.go)
            self.assertIn("payment_orphaned", g.detail)
            log.write_text("[checkout] start.created x=1\n")
            stale = [f"{j}=999" for j in glc_probe_jobs()]
            g = glc.gate_alerts(fb.backend(), log, self.dir, stale)
            self.assertFalse(g.go)
            self.assertIn("stale_job", g.detail)
            self.assertTrue(glc.gate_alerts(fb.backend(), log, self.dir, jobs).go)
            fb.health = 503
            self.assertFalse(glc.gate_alerts(fb.backend(), log, self.dir, jobs).go)
        finally:
            fb.close()

    def test_unreachable_backend_is_nogo(self):
        be = glc.Backend("http://127.0.0.1:9", timeout=1)
        be.token = "x"
        self.assertFalse(glc.gate_ledger_recon(be).go)


class FileGatesTest(Tmp):
    def drill(self, ok=True, started="2026-12-10T00:00:00Z"):
        p = self.dir / "drill.json"
        p.write_text(json.dumps({"ok": ok, "started_at": started}))
        return p

    def test_drill_age_and_result(self):
        self.assertTrue(glc.gate_drill(self.drill(), NOW).go)
        self.assertFalse(glc.gate_drill(self.drill(ok=False), NOW).go)
        self.assertFalse(glc.gate_drill(self.drill(started="2026-10-01T00:00:00Z"), NOW).go)
        self.assertFalse(glc.gate_drill(None, NOW).go)
        bad = self.dir / "bad.json"
        bad.write_text("{")
        g = glc.gate_drill(bad, NOW)
        self.assertFalse(g.go)
        self.assertIn("restore_test.py drill", g.fix)

    def test_secrets_names_only(self):
        env = {n: "v" * 40 for n in glc.secret_names()}
        self.assertTrue(glc.gate_secrets(env).go)
        env.pop("ORDER_LINK_SECRET", None)
        env["JWT_SECRET"] = ""
        g = glc.gate_secrets(env)
        self.assertFalse(g.go)
        self.assertIn("JWT_SECRET", g.detail)
        self.assertNotIn("v" * 40, g.detail + g.fix)
        self.assertIn("gen_secrets.py", g.fix)

    def test_live_guard(self):
        p = self.dir / "guard.ts"
        p.write_text("export const x = 1")
        g = glc.gate_live_guard(p)
        self.assertFalse(g.go)
        self.assertIn("D-020", g.detail)
        p.write_text("AC_ALLOW_LIVE_PAYMENTS AC_LIVE_PAYMENT_STORES")
        self.assertTrue(glc.gate_live_guard(p).go)

    def test_missing_script_names_branch(self):
        g = glc.missing_script("smoke", "nope_not_here.py")
        self.assertFalse(g.go)
        self.assertIsNone(glc.missing_script("preflight", "preflight.py"))

    def test_preflight_nogo_on_empty_env(self):
        env = self.dir / "e.env"
        env.write_text("NODE_ENV=production\n")
        g = glc.gate_preflight(env, self.dir)
        self.assertFalse(g.go)
        self.assertIn("BLOCK", g.detail)
        self.assertTrue((self.dir / "preflight.log").exists())


class WebhookGateTest(Tmp):
    def setUp(self):
        super().setUp()
        self.fake = FakeStripe()

    def tearDown(self):
        self.fake.close()
        super().tearDown()

    def test_webhook_gate(self):
        env = {"STRIPE_TEST_SECRET_KEY": TEST_KEY}
        url = "https://api.shop.example"
        handled = sws.handled_events()
        missing = [e for e in sws.LAUNCH_REQUIRED if e not in handled]
        g = glc.gate_webhook(env, url, self.fake.base)
        self.assertFalse(g.go)
        if missing:
            self.assertIn("PR 131", g.fix)
        self.fake.endpoints.append({"id": "we_1", "url": url + sws.webhook_path(), "status": "enabled",
                                    "enabled_events": handled})
        with mock.patch.object(sws, "LAUNCH_REQUIRED", tuple(handled)):
            self.assertTrue(glc.gate_webhook(env, url, self.fake.base).go)
            self.fake.endpoints[0]["enabled_events"] = handled[:1]
            g = glc.gate_webhook(env, url, self.fake.base)
            self.assertFalse(g.go)
            self.assertIn("--apply", g.fix)
        self.assertEqual([c for c in self.fake.calls if c[0] == "POST"], [])
        self.assertFalse(glc.gate_webhook({}, url, self.fake.base).go)
        self.assertFalse(glc.gate_webhook(env, None, self.fake.base).go)


class MainTest(Tmp):
    def run_main(self, *args):
        env = self.dir / "prod.env"
        if not env.exists():
            env.write_text("NODE_ENV=production\n")
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            code = glc.main(["--env-file", str(env), "--log-dir", str(self.dir / "logs"), *args], now=NOW)
        return code, out.getvalue()

    def test_table_nogo_and_json(self):
        js = self.dir / "g.json"
        with mock.patch.dict(os.environ, {}, clear=False):
            code, out = self.run_main("--json", str(js))
        self.assertEqual(code, 1)
        self.assertIn("VERDICT: NO-GO", out)
        for name in ("preflight", "secrets", "legal_seller", "live_guard", "webhook_events",
                     "smoke", "ledger_recon", "backup_drill", "alerts"):
            self.assertIn(name, out)
        data = json.loads(js.read_text())
        self.assertEqual(data["verdict"], "NO-GO")
        self.assertEqual(len(data["gates"]), 9)
        self.assertNotIn("OWNER STEP", out)

    def all_go(self):
        go = glc.Gate("x", True, "ok")
        names = ["gate_preflight", "gate_secrets", "gate_legal", "gate_live_guard", "gate_webhook",
                 "gate_smoke", "gate_ledger_recon", "gate_drill", "gate_alerts"]
        return contextlib.ExitStack(), [mock.patch.object(glc, n, return_value=go) for n in names]

    def test_all_go_prints_owner_step_then_approval_writes_switches_only(self):
        stack, patches = self.all_go()
        with stack:
            for p in patches:
                stack.enter_context(p)
            stack.enter_context(mock.patch.dict(os.environ, {"SMOKE_ADMIN_EMAIL": "o@x.test",
                                                              "SMOKE_ADMIN_PASSWORD": "pw"}))
            stack.enter_context(mock.patch.object(glc.Backend, "login", return_value=True))
            stack.enter_context(mock.patch.object(glc, "store_ids",
                                                  return_value=(["acstore_a", "acstore_b"], "")))
            code, out = self.run_main("--backend-url", "https://api.shop.example")
            self.assertEqual(code, 0)
            self.assertIn("VERDICT: GO", out)
            self.assertIn("OWNER STEP", out)
            self.assertIn("--approve", out)

            sw = self.dir / "sw.env"
            code, out = self.run_main("--backend-url", "https://api.shop.example",
                                      "--switches-out", str(sw), "--approve", "go live acstore_a")
            self.assertEqual(code, 1)
            self.assertFalse(sw.exists())

            code, out = self.run_main("--backend-url", "https://api.shop.example",
                                      "--switches-out", str(sw), "--approve", "GO LIVE acstore_a,acstore_b")
            self.assertEqual(code, 0, out)
            text = sw.read_text()
            self.assertIn("AC_ALLOW_LIVE_PAYMENTS=true", text)
            self.assertIn("AC_LIVE_PAYMENT_STORES=acstore_a,acstore_b", text)
            self.assertNotIn("sk_", text)
            self.assertEqual(os.stat(sw).st_mode & 0o777, 0o600)
            self.assertIn("--live", out)

            code, out = self.run_main("--switches-out", str(sw), "--approve", "GO LIVE acstore_a")
            self.assertEqual(code, 1)
            self.assertIn("refusing to overwrite", out)

            # IR-189 M2: an approved store id must exist in GET /admin/ac/stores
            sw2 = self.dir / "sw2.env"
            code, out = self.run_main("--backend-url", "https://api.shop.example", "--switches-out",
                                      str(sw2), "--approve", "GO LIVE acstore_a,acstore_zz")
            self.assertEqual(code, 1)
            self.assertIn("acstore_zz", out)
            self.assertFalse(sw2.exists())
            # without a backend login the ids cannot be checked: refused
            code, out = self.run_main("--switches-out", str(sw2), "--approve", "GO LIVE acstore_a")
            self.assertEqual(code, 1)
            self.assertFalse(sw2.exists())

    def test_plain_http_backend_refused(self):
        code, out = self.run_main("--backend-url", "http://api.shop.example")
        self.assertEqual(code, 2)
        self.assertIn("https", out)

    def test_approval_refused_when_any_gate_nogo(self):
        sw = self.dir / "sw.env"
        code, out = self.run_main("--switches-out", str(sw), "--approve", "GO LIVE acstore_a")
        self.assertEqual(code, 1)
        self.assertIn("REFUSED approval", out)
        self.assertFalse(sw.exists())


if __name__ == "__main__":
    unittest.main()
