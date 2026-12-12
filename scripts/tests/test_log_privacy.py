"""AG-015-05: the staging Caddy access log must mask or drop IP and user agent."""
import pathlib
import unittest

CADDY = (pathlib.Path(__file__).resolve().parents[2] / "Caddyfile.staging").read_text()


BLOCKS = sum(1 for l in CADDY.splitlines() if l.strip() == "log {")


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
        self.assertEqual(CADDY.count("format filter"), BLOCKS)

    def test_access_logs_kept_14_days(self):
        """AG-011-08 / D-046: every log block writes a file that Caddy deletes after 14 days."""
        self.assertEqual(CADDY.count("output file /var/log/caddy/"), BLOCKS)
        self.assertEqual(CADDY.count("roll_keep_for 336h"), BLOCKS)
        self.assertNotIn("output stdout", CADDY)
        compose = (pathlib.Path(__file__).resolve().parents[2] / "docker-compose.staging.yml").read_text()
        self.assertIn('"/var/log/caddy:uid=65534', compose)


if __name__ == "__main__":
    unittest.main()
