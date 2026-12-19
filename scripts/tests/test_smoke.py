import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "ops"))
import smoke  # noqa: E402

READY = '{"ready":true,"checks":{"postgres":"ok","redis":"ok","queue":"skipped"}}'


class SmokeParsersTest(unittest.TestCase):
    def test_health(self):
        self.assertIsNone(smoke.check_health(200, "OK\n"))
        self.assertIsNotNone(smoke.check_health(200, "nope"))
        self.assertIsNotNone(smoke.check_health(503, "OK"))

    def test_ready(self):
        self.assertIsNone(smoke.check_ready(200, READY))
        self.assertIsNotNone(smoke.check_ready(503, READY))
        self.assertIsNotNone(smoke.check_ready(200, READY.replace('"redis":"ok"', '"redis":"fail"')))
        self.assertIsNotNone(smoke.check_ready(200, "<html>"))

    def test_products_cart_config(self):
        self.assertIsNone(smoke.check_products(200, '{"products":[{"id":"p"}]}'))
        self.assertIsNotNone(smoke.check_products(200, '{"products":[]}'))
        self.assertIsNotNone(smoke.check_products(401, '{"message":"key"}'))
        self.assertIsNone(smoke.check_cart(200, '{"cart":{"id":"cart_1"}}'))
        self.assertIsNotNone(smoke.check_cart(400, '{"cart":{}}'))
        self.assertIsNone(smoke.check_store_config(200, '{"storefront_config":{"name":"x"}}'))
        self.assertIsNotNone(smoke.check_store_config(404, '{"code":"store_not_found"}'))

    def test_hsts(self):
        self.assertIsNone(smoke.check_hsts({}))
        self.assertIsNone(smoke.check_hsts({"Strict-Transport-Security": "max-age=31536000"}))
        self.assertIsNotNone(
            smoke.check_hsts({"strict-transport-security": "max-age=1; includeSubDomains"})
        )

    def test_robots_and_sitemap_switch(self):
        off = "User-Agent: *\nDisallow: /\n"
        on = "User-Agent: *\nAllow: /\nDisallow: /nl/cart\n"
        self.assertIsNone(smoke.check_robots(200, off, False))
        self.assertIsNotNone(smoke.check_robots(200, on, False))
        self.assertIsNone(smoke.check_robots(200, on, True))
        self.assertIsNotNone(smoke.check_robots(200, off, True))
        empty = '<?xml version="1.0"?><urlset></urlset>'
        full = "<urlset><url><loc>https://x/nl</loc></url></urlset>"
        self.assertIsNone(smoke.check_sitemap(200, empty, False))
        self.assertIsNotNone(smoke.check_sitemap(200, full, False))
        self.assertIsNone(smoke.check_sitemap(200, full, True))
        self.assertIsNotNone(smoke.check_sitemap(200, empty, True))


if __name__ == "__main__":
    unittest.main()
