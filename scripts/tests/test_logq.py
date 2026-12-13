import io
import json
import subprocess
import sys
import tempfile
import unittest
from contextlib import redirect_stdout
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts/org"))
import logq  # noqa: E402

LINES = [
    json.dumps({"level": "warn", "message": "[checkout] start.buyer_velocity request_id=req-aaaa1111", "timestamp": "2026-12-13T00:30:00Z"}),
    json.dumps({"level": "info", "message": "[checkout] start.price_changed cart_id=cart_1 request_id=req-aaaa1111", "timestamp": "2026-12-13T00:30:01Z"}),
    json.dumps({"level": "http", "request_id": "req-aaaa1111", "method": "POST", "path": "/store/ac/checkout/cart_1/start", "status": 429, "duration": 12.5}),
    json.dumps({"level": "http", "request_id": "-", "method": "GET", "path": "/ready", "status": 200}),
    json.dumps({"level": "error", "message": "[post-purchase] risk.approval_request_failed order_id=order_1 request_id=req-bbbb2222"}),
    "[stripe-webhook] webhook.rejected reason=no_signature request_id=req-bbbb2222",
    "not a log line at all",
    "{broken json",
    json.dumps({"level": "info", "message": "Server is ready on port 9000"}),
    "",
]


def run(*argv):
    buf = io.StringIO()
    with tempfile.NamedTemporaryFile("w", suffix=".log", delete=False) as f:
        f.write("\n".join(LINES) + "\n")
        path = f.name
    with redirect_stdout(buf):
        code = logq.main([path, *argv])
    return code, buf.getvalue().splitlines()


class LogqTest(unittest.TestCase):
    def test_parse_shapes(self):
        rec = logq.parse_line(LINES[1])
        self.assertEqual(rec["scope"], "checkout")
        self.assertEqual(rec["event"], "start.price_changed")
        self.assertEqual(rec["fields"]["cart_id"], "cart_1")
        self.assertEqual(rec["request_id"], "req-aaaa1111")
        self.assertEqual(rec["level"], "info")
        access = logq.parse_line(LINES[2])
        self.assertEqual((access["event"], access["request_id"]), ("access", "req-aaaa1111"))
        self.assertIsNone(logq.parse_line(LINES[3])["request_id"])
        plain = logq.parse_line(LINES[5])
        self.assertEqual((plain["scope"], plain["request_id"]), ("stripe-webhook", "req-bbbb2222"))
        for bad in LINES[6:]:
            self.assertIsNone(logq.parse_line(bad))

    def test_filter_by_request_id_includes_access_log(self):
        code, out = run("--id", "req-aaaa1111")
        self.assertEqual(code, 0)
        self.assertEqual(len(out), 3)
        self.assertTrue(any("[http] access" in l and "status=429" in l for l in out))
        self.assertFalse(any("request_id=" in l for l in out))

    def test_event_glob_scope_level_and_count(self):
        self.assertEqual(run("--event", "start.*", "--count")[1], ["2"])
        self.assertEqual(run("--scope", "post-purchase", "--count")[1], ["1"])
        self.assertEqual(run("--level", "error", "--count")[1], ["1"])
        self.assertEqual(run("--id", "req-bbbb2222", "--event", "webhook.*", "--count")[1], ["1"])

    def test_json_output_and_no_match_exit_code(self):
        code, out = run("--id", "req-bbbb2222", "--json")
        self.assertEqual(code, 0)
        objs = [json.loads(l) for l in out]
        self.assertEqual({o["scope"] for o in objs}, {"post-purchase", "stripe-webhook"})
        self.assertTrue(all("raw" not in o for o in objs))
        code, out = run("--id", "req-none0000")
        self.assertEqual((code, out), (1, []))

    def test_stdin_cli(self):
        r = subprocess.run(
            [sys.executable, str(ROOT / "scripts/org/logq.py"), "--event", "webhook.rejected"],
            input="\n".join(LINES), capture_output=True, text=True,
        )
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertIn("[stripe-webhook] webhook.rejected reason=no_signature", r.stdout)


if __name__ == "__main__":
    unittest.main()
