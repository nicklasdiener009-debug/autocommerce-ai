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

    def test_link_tokens_in_the_query_are_redacted_in_every_log_block(self):
        # AG-016-05: order-status link (k) and newsletter link (token).
        self.assertEqual(CADDY.count("request>uri query {"), CADDY.count("format filter"))
        self.assertEqual(CADDY.count("replace k REDACTED"), CADDY.count("format filter"))
        self.assertEqual(CADDY.count("replace token REDACTED"), CADDY.count("format filter"))

    def test_every_log_block_is_filtered(self):
        self.assertEqual(CADDY.count("format filter"), BLOCKS)

    def test_access_log_kept_14_days(self):
        """AG-011-08 / D-046: the site access log is a file Caddy prunes; the runtime log stays on stdout."""
        self.assertEqual(CADDY.count("output file /var/log/caddy/"), 1)
        self.assertEqual(CADDY.count("roll_keep_for 336h"), 1)
        self.assertEqual(CADDY.count("output stdout"), 1)
        compose = (pathlib.Path(__file__).resolve().parents[2] / "docker-compose.staging.yml").read_text()
        self.assertIn('"/var/log/caddy:uid=65534', compose)
        # worst case roll_size 10 MiB x (roll_keep 3 + active) must fit the tmpfs
        size = int(compose.split("/var/log/caddy:uid=65534")[1].split("size=")[1].split("m")[0])
        self.assertGreaterEqual(size, 10 * 4 * 2)


if __name__ == "__main__":
    unittest.main()
