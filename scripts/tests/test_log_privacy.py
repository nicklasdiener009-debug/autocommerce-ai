"""AG-015-05: the staging Caddy access log must mask or drop IP and user agent."""
import pathlib
import unittest

CADDY = (pathlib.Path(__file__).resolve().parents[2] / "Caddyfile.staging").read_text()


class CaddyLogPrivacy(unittest.TestCase):
    def test_no_plain_json_access_log(self):
        for line in CADDY.splitlines():
            self.assertNotEqual(line.strip(), "format json", "unfiltered access log")

    def test_ip_masked_and_identifying_headers_dropped(self):
        for needle in (
            "request>remote_ip ip_mask",
            "request>client_ip ip_mask",
            "request>remote_port delete",
            "request>headers>User-Agent delete",
            "request>headers>X-Forwarded-For delete",
        ):
            self.assertIn(needle, CADDY)

    def test_every_log_block_is_filtered(self):
        self.assertEqual(CADDY.count("format filter"), CADDY.count("log {"))


if __name__ == "__main__":
    unittest.main()
