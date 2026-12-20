"""Tests for scripts/ops/stripe_webhook_setup.py (B162-01).

The fixture is a local fake of Stripe's /v1/webhook_endpoints API (same JSON
shapes as Stripe's responses); nothing here talks to Stripe. Fake keys are
built by concatenation so no key-shaped literal is committed.
"""
import io
import json
import os
import re
import sys
import tempfile
import threading
import unittest
import urllib.parse
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "ops"))
import stripe_webhook_setup as sws  # noqa: E402

TEST_KEY = "sk_" + "test_" + "fixture123"
LIVE_KEY = "sk_" + "live_" + "fixture123"
WHSEC = "whsec_" + "fixture456"
BACKEND = "https://api.shop.example"


class FakeStripe:
    def __init__(self):
        self.endpoints: list[dict] = []
        self.calls: list[tuple[str, str]] = []
        self.auth: list[str] = []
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

            def do_GET(self):
                fake.calls.append(("GET", self.path))
                fake.auth.append(self.headers.get("Authorization", ""))
                if not self.path.startswith("/v1/webhook_endpoints"):
                    return self._send(404, {"error": {"message": "no"}})
                self._send(200, {"object": "list", "data": fake.endpoints, "has_more": False})

            def do_POST(self):
                n = int(self.headers.get("Content-Length", 0))
                form = urllib.parse.parse_qs(self.rfile.read(n).decode())
                fake.calls.append(("POST", self.path))
                events = form.get("enabled_events[]", [])
                if self.path == "/v1/webhook_endpoints":
                    ep = {"id": f"we_{len(fake.endpoints) + 1}", "object": "webhook_endpoint",
                          "url": form["url"][0], "enabled_events": events,
                          "status": "enabled", "secret": WHSEC}
                    fake.endpoints.append({k: v for k, v in ep.items() if k != "secret"})
                    return self._send(200, ep)
                ep_id = self.path.rsplit("/", 1)[-1]
                for ep in fake.endpoints:
                    if ep["id"] == ep_id:
                        ep["enabled_events"] = events
                        ep["status"] = "disabled" if form.get("disabled") == ["true"] else "enabled"
                        return self._send(200, ep)
                self._send(404, {"error": {"message": "No such webhook endpoint"}})

        self.server = HTTPServer(("127.0.0.1", 0), H)
        self.base = f"http://127.0.0.1:{self.server.server_address[1]}"
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def close(self):
        self.server.shutdown()
        self.server.server_close()


def handler_literals() -> set[str]:
    """Event types the handlers compare `event.type` against."""
    files = sws.handler_files() + [sws.GUARD_FILE]
    found = set()
    for p in files:
        src = sws._strip_comments(p.read_text(encoding="utf-8"))
        found |= set(re.findall(r"""event\.type\s*[!=]==\s*["']([a-z_]+(?:\.[a-z_]+)+)["']""", src))
        found |= set(re.findall(r"""case\s+["']([a-z_]+(?:\.[a-z_]+)+)["']\s*:""", src))
    return found


class EventListTest(unittest.TestCase):
    def test_every_handled_literal_is_subscribed(self):
        events = set(sws.handled_events())
        missing = handler_literals() - events
        self.assertEqual(missing, set(), "handler compares event types the setup would not subscribe")

    def test_known_handled_events_present(self):
        events = set(sws.handled_events())
        for e in ("checkout.session.completed", "checkout.session.async_payment_succeeded",
                  "checkout.session.async_payment_failed", "checkout.session.expired",
                  "charge.dispute.created", "charge.dispute.closed",
                  "charge.dispute.funds_withdrawn", "charge.dispute.funds_reinstated"):
            self.assertIn(e, events)

    def test_launch_required_tracks_source(self):
        # Every handled event that is required at launch is subscribed; the
        # ones without a handler yet are reported, never invented.
        events = set(sws.handled_events())
        missing = [e for e in sws.LAUNCH_REQUIRED if e not in events]
        self.assertTrue(set(missing) <= {"refund.failed", "charge.refund.updated"}, missing)

    def test_new_event_array_is_picked_up(self):
        with tempfile.TemporaryDirectory() as d:
            Path(d, "x.ts").write_text(
                'export const NEW_EVENT_TYPES = [\n  "refund.failed", // c\n  "refund.updated",\n] as const\n'
                '/* export const OLD_EVENT_TYPES = ["charge.failed"] */\n')
            Path(d, "x.unit.spec.ts").write_text('export const T_EVENT_TYPES = ["spec.only"]')
            self.assertEqual(sws.handled_events(Path(d)), ["refund.failed", "refund.updated"])

    def test_webhook_path_from_guard(self):
        self.assertEqual(sws.webhook_path(), "/hooks/payment/stripe-checkout_stripe-checkout")


class KeyAndUrlTest(unittest.TestCase):
    def test_live_key_refused_without_flag(self):
        with self.assertRaises(sws.Refused):
            sws.check_key(LIVE_KEY, live=False)
        sws.check_key(LIVE_KEY, live=True)

    def test_test_key_with_live_flag_refused(self):
        with self.assertRaises(sws.Refused):
            sws.check_key(TEST_KEY, live=True)

    def test_publishable_or_empty_key_refused(self):
        for k in ("", "pk_" + "test_" + "x", "whsec_x"):
            with self.assertRaises(sws.Refused):
                sws.check_key(k, live=False)

    def test_url_rules(self):
        self.assertEqual(sws.endpoint_url("https://a.example/", "/h"), "https://a.example/h")
        self.assertEqual(sws.endpoint_url("http://localhost:9000", "/h"), "http://localhost:9000/h")
        for bad in ("http://a.example", "https://a.example/?x=1", "ftp://a.example", "https://"):
            with self.assertRaises(sws.Refused):
                sws.endpoint_url(bad, "/h")


class RunTest(unittest.TestCase):
    def setUp(self):
        self.fake = FakeStripe()
        self.tmp = tempfile.TemporaryDirectory()
        self.secret = Path(self.tmp.name, "whsec")

    def tearDown(self):
        self.fake.close()
        self.tmp.cleanup()

    def run_cli(self, *args, key=TEST_KEY):
        out = io.StringIO()
        env = {"STRIPE_TEST_SECRET_KEY": key} if key is not None else {}
        argv = ["--backend-url", BACKEND, "--api-base", self.fake.base, "--allow-missing", *args]
        code = sws.run(argv, env=env, out=out)
        return code, out.getvalue()

    def test_dry_run_is_default_and_writes_nothing(self):
        code, out = self.run_cli()
        self.assertEqual(code, 0)
        self.assertIn("mode=DRY-RUN", out)
        self.assertIn("plan=create", out)
        self.assertEqual([c for c in self.fake.calls if c[0] == "POST"], [])

    def test_no_key_dry_run_does_not_contact_stripe(self):
        code, out = self.run_cli(key=None)
        self.assertEqual(code, 0)
        self.assertEqual(self.fake.calls, [])

    def test_live_key_refused_before_any_call(self):
        code, out = self.run_cli("--apply", "--secret-out", str(self.secret), key=LIVE_KEY)
        self.assertEqual(code, 1)
        self.assertIn("REFUSED live key", out)
        self.assertEqual(self.fake.calls, [])

    def test_create_then_idempotent(self):
        code, out = self.run_cli("--apply", "--secret-out", str(self.secret))
        self.assertEqual(code, 0, out)
        self.assertIn("created endpoint=we_1", out)
        self.assertIn("STRIPE_WEBHOOK_SECRET", out)
        self.assertNotIn(WHSEC, out)
        self.assertNotIn(TEST_KEY, out)
        self.assertEqual(self.secret.read_text().strip(), WHSEC)
        self.assertEqual(os.stat(self.secret).st_mode & 0o777, 0o600)
        ep = self.fake.endpoints[0]
        self.assertEqual(ep["url"], BACKEND + "/hooks/payment/stripe-checkout_stripe-checkout")
        self.assertEqual(sorted(ep["enabled_events"]), sws.handled_events())
        self.assertEqual(self.fake.auth[0], "Bearer " + TEST_KEY)

        posts = len([c for c in self.fake.calls if c[0] == "POST"])
        code, out = self.run_cli("--apply", "--secret-out", str(self.secret))
        self.assertEqual(code, 0, out)
        self.assertIn("plan=noop", out)
        self.assertEqual(len([c for c in self.fake.calls if c[0] == "POST"]), posts)
        self.assertEqual(len(self.fake.endpoints), 1)

    def test_update_fixes_drifted_events_and_reenables(self):
        url = BACKEND + "/hooks/payment/stripe-checkout_stripe-checkout"
        self.fake.endpoints.append({"id": "we_9", "url": url, "status": "disabled",
                                    "enabled_events": ["checkout.session.completed"]})
        code, out = self.run_cli("--apply")
        self.assertEqual(code, 0, out)
        self.assertIn("plan=update endpoint=we_9", out)
        self.assertEqual(sorted(self.fake.endpoints[0]["enabled_events"]), sws.handled_events())
        self.assertEqual(self.fake.endpoints[0]["status"], "enabled")
        self.assertFalse(self.secret.exists())

    def test_create_needs_secret_out_and_never_overwrites(self):
        code, out = self.run_cli("--apply")
        self.assertEqual(code, 1)
        self.assertIn("--secret-out", out)
        self.secret.write_text("keep")
        code, out = self.run_cli("--apply", "--secret-out", str(self.secret))
        self.assertEqual(code, 1)
        self.assertEqual(self.secret.read_text(), "keep")
        self.assertEqual([c for c in self.fake.calls if c[0] == "POST"], [])

    def test_duplicate_endpoints_refused(self):
        url = BACKEND + "/hooks/payment/stripe-checkout_stripe-checkout"
        for i in (1, 2):
            self.fake.endpoints.append({"id": f"we_{i}", "url": url, "status": "enabled",
                                        "enabled_events": []})
        code, out = self.run_cli("--apply")
        self.assertEqual(code, 1)
        self.assertIn("2 endpoints", out)

    def test_missing_launch_events_block_apply_without_flag(self):
        missing = [e for e in sws.LAUNCH_REQUIRED if e not in sws.handled_events()]
        out = io.StringIO()
        code = sws.run(["--backend-url", BACKEND, "--api-base", self.fake.base, "--apply"],
                       env={"STRIPE_TEST_SECRET_KEY": TEST_KEY}, out=out)
        if missing:
            self.assertEqual(code, 1)
            self.assertIn("WARN launch-required", out.getvalue())
            self.assertEqual(self.fake.calls, [])
        else:
            self.assertEqual(code, 1)  # create without --secret-out
            self.assertIn("--secret-out", out.getvalue())

    def test_remote_api_base_refused(self):
        out = io.StringIO()
        code = sws.run(["--backend-url", BACKEND, "--api-base", "https://evil.example"],
                       env={"STRIPE_TEST_SECRET_KEY": TEST_KEY}, out=out)
        self.assertEqual(code, 1)


if __name__ == "__main__":
    unittest.main()
