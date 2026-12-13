import importlib.util
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location("contrast_check", ROOT / "scripts/org/contrast_check.py")
cc = importlib.util.module_from_spec(spec)
spec.loader.exec_module(cc)


class ContrastMathTest(unittest.TestCase):
    def test_known_pairs(self):
        # WCAG reference values: black on white is 21:1; #767676 on white is the lightest grey that passes AA (4.54).
        self.assertAlmostEqual(cc.contrast(cc.parse_hex("#000"), cc.parse_hex("#ffffff")), 21.0, places=2)
        self.assertAlmostEqual(cc.contrast(cc.parse_hex("#767676"), cc.parse_hex("#fff")), 4.54, places=2)
        self.assertLess(cc.contrast(cc.parse_hex("#777777"), cc.parse_hex("#ffffff")), 4.5)

    def test_symmetric_and_identity(self):
        a, b = cc.parse_hex("#1f4fd1"), cc.parse_hex("#f8f9fb")
        self.assertEqual(cc.contrast(a, b), cc.contrast(b, a))
        self.assertAlmostEqual(cc.contrast(a, a), 1.0)

    def test_parse_and_large_text(self):
        self.assertEqual(cc.parse_hex("#abc"), (170, 187, 204))
        self.assertIsNone(cc.parse_hex("rgb(0,0,0)"))
        self.assertTrue(cc.is_large({"font-size": "1.5rem"}))
        self.assertTrue(cc.is_large({"font-size": "1.25rem", "font-weight": "700"}))
        self.assertFalse(cc.is_large({"font-size": "1.25rem"}))
        self.assertFalse(cc.is_large({}))


class StorefrontCheckTest(unittest.TestCase):
    def make(self, globals_css, extra=""):
        d = tempfile.TemporaryDirectory()
        self.addCleanup(d.cleanup)
        root = Path(d.name)
        (root / "app").mkdir()
        (root / "app/globals.css").write_text(globals_css)
        if extra:
            (root / "x.module.css").write_text(extra)
        return root

    TOKENS = ":root{--bg:#ffffff;--surface:#ffffff;--text:#000000;--muted:#777777;--accent:#1f4fd1;}"

    def test_failing_token_and_rule_pairs_are_reported(self):
        root = self.make(self.TOKENS, ".note{color:var(--muted);background:var(--surface)} .big{color:#777777;font-size:2rem}")
        results, _ = cc.check(root)
        bad = {(r["fg"], r["bg"]) for r in results if not r["ok"]}
        self.assertIn(("--muted", "--bg"), bad)  # token matrix
        self.assertIn(("var(--muted)", "var(--surface)"), bad)  # rule pair
        self.assertNotIn(("#777777", "--bg"), bad)  # large text needs only 3:1 (4.48)
        self.assertEqual(cc.main(["--css", str(root)]), 1)

    def test_skips_gradients_and_unknown_values(self):
        root = self.make(self.TOKENS, ".g{background:linear-gradient(#000,#fff);color:#fff} .r{color:rgb(1,2,3)}")
        _, skipped = cc.check(root)
        self.assertEqual(len(skipped) >= 2, True)

    def test_repo_storefront_passes_aa(self):
        results, _ = cc.check()
        self.assertGreater(len(results), 20)
        self.assertEqual([r for r in results if not r["ok"]], [])


if __name__ == "__main__":
    unittest.main()
