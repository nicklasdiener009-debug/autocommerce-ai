import json
import sys
import threading
import unittest
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "ops"))
import smoke  # noqa: E402

SESSION = "cs_test_a1B2c3"


def make_handler(state):
    class H(BaseHTTPRequestHandler):
        def log_message(self, *a):
            pass

        def reply(self, code, body):
            raw = json.dumps(body).encode()
            self.send_response(code)
            self.send_header("content-type", "application/json")
            self.send_header("content-length", str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)

        def route(self):
            n = int(self.headers.get("content-length") or 0)
            if n:
                self.rfile.read(n)
            path = self.path.split("?")[0]
            state["hits"].append(f"{self.command} {path}")
            if path == "/health":
                return self.reply(200, {})
            if path == "/ready":
                return self.reply(state.get("ready", 200), {"ready": state.get("ready", 200) == 200, "checks": {"redis": "fail"}})
            if path == "/auth/user/emailpass":
                return self.reply(200, {"token": "t"})
            if path == "/admin/ac/monitoring":
                return self.reply(200 if self.headers.get("authorization") == "Bearer t" else 401, {})
            if path == "/store/ac/storefront-config":
                return self.reply(200, {"storefront_config": {}})
            if path == "/store/regions":
                return self.reply(200, {"regions": [{"id": "reg", "countries": [{"iso_2": "nl"}]}]})
            if path == "/store/products":
                return self.reply(200, {"products": [{"variants": [{"id": "var"}]}]})
            if path == "/store/carts":
                return self.reply(200, {"cart": {"id": "cart1"}})
            if path.startswith("/store/carts/"):
                return self.reply(200, {})
            if path == "/store/shipping-options":
                return self.reply(200, {"shipping_options": [{"id": "so"}]})
            if path == "/store/ac/checkout/cart1/start":
                return self.reply(200, {"order_ref": "ref", "access_token": "tok",
                                        "checkout_url": f"https://checkout.stripe.com/c/pay/{state.get('session', SESSION)}"})
            if path == "/store/ac/orders/ref/status":
                return self.reply(200, {"state": state.get("order_state", "pending")})
            if path == f"/v1/checkout/sessions/{SESSION}/expire":
                return self.reply(200, {})
            return self.reply(404, {})

        do_GET = do_POST = route

    return H


class SmokeTest(unittest.TestCase):
    def serve(self, **state):
        state["hits"] = []
        srv = HTTPServer(("127.0.0.1", 0), make_handler(state))
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        self.addCleanup(srv.server_close)
        self.addCleanup(srv.shutdown)
        return f"http://127.0.0.1:{srv.server_port}", state

    ARGS = ["--publishable-key", "pk", "--admin-email", "a@x", "--admin-password", "pw", "--stripe-key", "sk_test_x"]

    def run_smoke(self, url, extra=(), env=None):
        import os
        old = os.environ.get("SMOKE_STRIPE_API")
        os.environ["SMOKE_STRIPE_API"] = url
        try:
            return smoke.main(["--base-url", url, *self.ARGS, *extra])
        finally:
            if old is None:
                os.environ.pop("SMOKE_STRIPE_API")
            else:
                os.environ["SMOKE_STRIPE_API"] = old

    def test_happy_path_expires_the_session(self):
        url, st = self.serve()
        self.assertEqual(self.run_smoke(url), 0)
        self.assertIn(f"POST /v1/checkout/sessions/{SESSION}/expire", st["hits"])

    def test_not_ready_fails_with_reason(self):
        url, _ = self.serve(ready=503)
        self.assertEqual(self.run_smoke(url), 1)

    def test_unpaid_wait_mode_fails_and_paid_passes(self):
        url, _ = self.serve()
        self.assertEqual(self.run_smoke(url, ["--order-ref", "ref", "--order-token", "tok", "--wait", "0"]), 1)
        url, _ = self.serve(order_state="paid")
        self.assertEqual(self.run_smoke(url, ["--order-ref", "ref", "--order-token", "tok", "--wait", "5"]), 0)

    def test_non_test_checkout_session_is_refused(self):
        url, st = self.serve(session="cs_live_zzz")
        self.assertEqual(self.run_smoke(url), 1)
        self.assertFalse([h for h in st["hits"] if "/v1/" in h])

    def test_live_stripe_key_refused_before_any_call(self):
        url, st = self.serve()
        self.assertEqual(smoke.main(["--base-url", url, "--stripe-key", "sk_live_" + "abc"]), 2)
        self.assertEqual(st["hits"], [])

    def test_unreachable_server(self):
        self.assertEqual(smoke.main(["--base-url", "http://127.0.0.1:9", *self.ARGS]), 1)


if __name__ == "__main__":
    unittest.main()
