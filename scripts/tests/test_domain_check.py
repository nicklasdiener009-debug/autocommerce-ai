import http.server
import shutil
import ssl
import subprocess
import sys
import tempfile
import threading
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "ops"))
import domain_check as dc  # noqa: E402

GOOD = {
    "Strict-Transport-Security": "max-age=31536000",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "strict-origin-when-cross-origin",
    "Permissions-Policy": "camera=()",
    "Content-Security-Policy-Report-Only": "default-src 'self'; frame-ancestors 'none'",
}


def make_cert(d: Path, days: int) -> tuple[str, str]:
    key, crt = str(d / f"k{days}.pem"), str(d / f"c{days}.pem")
    subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", key, "-out", crt,
                    "-days", str(days), "-subj", "/CN=example.test",
                    "-addext", "subjectAltName=DNS:example.test,DNS:www.example.test"],
                   check=True, capture_output=True)
    return key, crt


class Stub:
    def __init__(self, headers, key=None, crt=None, www_redirect=True):
        stub = self

        class H(http.server.BaseHTTPRequestHandler):
            server_version = "stub"
            sys_version = ""
            def log_message(self, *a):  # quiet
                pass

            def do_GET(self):
                host = self.headers.get("Host", "")
                if key is None:  # plain HTTP listener: always redirect to https
                    self.send_response(301)
                    self.send_header("Location", "https://example.test/")
                elif host.startswith("www.") and www_redirect:
                    self.send_response(301)
                    self.send_header("Location", "https://example.test/")
                else:
                    self.send_response(200)
                    for k, v in stub.headers.items():
                        self.send_header(k, v)
                self.send_header("Content-Length", "0")
                self.end_headers()

        self.headers = headers
        self.srv = http.server.HTTPServer(("127.0.0.1", 0), H)
        if key:
            ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
            ctx.load_cert_chain(crt, key)
            self.srv.socket = ctx.wrap_socket(self.srv.socket, server_side=True)
        self.port = self.srv.server_address[1]
        threading.Thread(target=self.srv.serve_forever, daemon=True).start()

    def close(self):
        self.srv.shutdown()
        self.srv.server_close()


@unittest.skipUnless(shutil.which("openssl"), "openssl needed for the stub certificate")
class DomainCheckTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        cls.d = Path(cls.tmp.name)
        cls.k90, cls.c90 = make_cert(cls.d, 90)
        cls.k3, cls.c3 = make_cert(cls.d, 3)

    @classmethod
    def tearDownClass(cls):
        cls.tmp.cleanup()

    def run_check(self, headers, key, crt, ca=None, **kw):
        https = Stub(headers, key, crt, **kw)
        plain = Stub({})
        try:
            return dc.run(f"https://example.test:{https.port}", None, ca or crt, "127.0.0.1", plain.port, 21, 7)
        finally:
            https.close()
            plain.close()

    def statuses(self, res):
        return {(c, s) for c, s, _ in res}

    def test_all_good(self):
        res = self.run_check(GOOD, self.k90, self.c90)
        self.assertTrue(all(s == "OK" for _, s, _ in res), res)
        self.assertEqual({c for c, _, _ in res}, {"dns", "tls", "http", "www", "hsts", "headers"})

    def test_include_subdomains_fails(self):
        h = dict(GOOD, **{"Strict-Transport-Security": "max-age=31536000; includeSubDomains"})
        self.assertIn(("hsts", "FAIL"), self.statuses(self.run_check(h, self.k90, self.c90)))

    def test_missing_headers_fail(self):
        res = self.run_check({"Strict-Transport-Security": "max-age=31536000"}, self.k90, self.c90)
        self.assertIn(("headers", "FAIL"), self.statuses(res))

    def test_www_not_redirecting_fails(self):
        self.assertIn(("www", "FAIL"), self.statuses(self.run_check(GOOD, self.k90, self.c90, www_redirect=False)))

    def test_short_certificate_validity(self):
        res = self.run_check(GOOD, self.k3, self.c3)
        self.assertIn(("tls", "FAIL"), self.statuses(res))  # 3 days < fail 7

    def test_untrusted_certificate_fails_closed(self):
        res = self.run_check(GOOD, self.k90, self.c90, ca=self.c3)  # wrong CA file
        self.assertIn(("tls", "FAIL"), self.statuses(res))

    def test_judge_hsts(self):
        self.assertEqual(dc.judge_hsts(None)[0], "FAIL")
        self.assertEqual(dc.judge_hsts("max-age=100")[0], "WARN")
        self.assertEqual(dc.judge_hsts("max-age=31536000; preload")[0], "FAIL")
        self.assertEqual(dc.judge_hsts("max-age=31536000")[0], "OK")

    def test_cli_rejects_bad_input(self):
        self.assertEqual(dc.main(["http://example.test"]), 2)
        self.assertEqual(dc.main(["https://exa mple.test"]), 2)
        self.assertEqual(dc.main(["https://example.test", "--connect", "a;b"]), 2)


if __name__ == "__main__":
    unittest.main()
