"""AG-015-28: Caddyfile.staging cache, compression and security header rules."""
import pathlib
import unittest

CADDY = (pathlib.Path(__file__).resolve().parents[2] / "Caddyfile.staging").read_text()


def block(name):
    start = CADDY.index("\n" + name + " {")
    return CADDY[start : CADDY.index("\n}\n", start)]


class CaddyHeaders(unittest.TestCase):
    def test_compression_and_common_security_headers(self):
        common = block("(common)")
        for needle in ("encode zstd gzip", "X-Content-Type-Options nosniff",
                       "Referrer-Policy", "Permissions-Policy", "-Server"):
            self.assertIn(needle, common)

    def test_storefront_caches_hashed_assets_immutable_only(self):
        sf = block(":8000")
        self.assertIn("path /_next/static/*", sf)
        self.assertIn("immutable", sf)
        # the second immutable is the content-hashed supplier image mirror (B169-11)
        self.assertIn("handle /static/mirror/*", sf)
        self.assertEqual(sf.count("immutable"), 2)
        self.assertIn("?Cache-Control", sf)  # HTML default only when Next sent none

    def test_api_admin_and_mail_are_uncached(self):
        self.assertIn("header >Cache-Control \"no-store\"", block("(uncached)"))
        self.assertIn("import uncached-except-catalogue", block(":9000"))
        ex = block("(uncached-except-catalogue)")  # AG-015-46: store read cache header passes
        self.assertIn("path /store/products /store/products/*", ex)
        self.assertIn("header @notcatalogue >Cache-Control \"no-store\"", ex)
        self.assertIn("import uncached", block(":8025"))
        self.assertNotIn("immutable", block(":9000"))

    def test_frame_ancestors_and_no_active_hsts(self):
        self.assertIn("frame-ancestors 'self'", block(":9000"))
        self.assertIn("frame-ancestors 'none'", block(":8025"))
        self.assertEqual(CADDY.count("import hsts"), 0)  # plain-HTTP tunnel: owner decision P3-02/03
        self.assertNotIn("Content-Security-Policy", block(":8000"))  # Next owns the storefront CSP


if __name__ == "__main__":
    unittest.main()
