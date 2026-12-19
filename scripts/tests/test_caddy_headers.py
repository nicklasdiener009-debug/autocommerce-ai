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
        self.assertEqual(sf.count("immutable"), 1)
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


class HstsDecision(unittest.TestCase):
    """B168-12: HSTS without includeSubDomains and without preload, in every config file."""

    def test_no_include_subdomains_or_preload_in_any_tracked_config(self):
        import re
        import subprocess
        root = pathlib.Path(__file__).resolve().parents[2]
        files = subprocess.run(["git", "ls-files"], cwd=root, capture_output=True, text=True,
                               check=True).stdout.split()
        pat = re.compile(r"includesubdomains|[;\s\"']preload\b", re.I)
        scanned = [f for f in files if re.search(
            r"(caddyfile|nginx|\.conf$|next\.config\.|proxy\.ts$|middlewares?\.ts$)", f, re.I)
            and "node_modules" not in f]
        self.assertIn("Caddyfile.staging", scanned)
        bad = []
        for f in scanned:
            for n, line in enumerate((root / f).read_text(errors="ignore").splitlines(), 1):
                if "strict-transport-security" in line.lower() and pat.search(line):
                    bad.append(f"{f}:{n}")
        self.assertEqual(bad, [], "HSTS must not set includeSubDomains or preload (owner decision)")

    def test_hsts_snippet_still_defined_with_max_age(self):
        self.assertIn("max-age=31536000", block("(hsts)"))
