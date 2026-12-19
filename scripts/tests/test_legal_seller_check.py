"""B162-03: LEGAL_SELLER form validator and the preflight hint."""
import contextlib
import io
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent.parent
sys.path.insert(0, str(ROOT / "scripts" / "ops"))
import legal_seller_check as lsc  # noqa: E402
import preflight as pf  # noqa: E402

GOOD = {
    "LEGAL_SELLER_NAME": "Vormgever Handel B.V.", "LEGAL_SELLER_STREET": "Kerkstraat 12",
    "LEGAL_SELLER_POSTAL_CODE": "1011 AB", "LEGAL_SELLER_CITY": "Amsterdam", "LEGAL_SELLER_COUNTRY": "NL",
    "LEGAL_SELLER_VAT_ID": "NL123456789B01", "LEGAL_SELLER_EMAIL": "info@vormgever.nl",
    "LEGAL_SELLER_PHONE": "+31 20 123 4567", "LEGAL_SELLER_KVK": "12345678",
    "LEGAL_SELLER_REGISTER": "KvK Amsterdam", "LEGAL_SELLER_REPRESENTATIVE": "A. Jansen",
    "LEGAL_RETURN_ADDRESS": "Kerkstraat 12, 1011 AB Amsterdam", "LEGAL_DELIVERY_DAYS": "2-4",
}


class LegalSellerTest(unittest.TestCase):
    def test_good_form_is_complete(self):
        self.assertEqual(lsc.validate(GOOD), [])

    def test_template_has_every_key_and_is_incomplete(self):
        env = lsc.parse((ROOT / "docs" / "operations" / "legal-seller.template.env").read_text())
        for k in lsc.REQUIRED:
            self.assertIn(k, env)
        self.assertTrue(lsc.validate(env))

    def test_each_format_rule(self):
        def bad(**kw):
            return {k for k, _ in lsc.validate({**GOOD, **kw})}
        self.assertEqual(bad(LEGAL_SELLER_VAT_ID="NL12345"), {"LEGAL_SELLER_VAT_ID"})
        self.assertEqual(bad(LEGAL_SELLER_VAT_ID="XX123456789"), {"LEGAL_SELLER_VAT_ID"})
        self.assertEqual(bad(LEGAL_SELLER_EMAIL="nope"), {"LEGAL_SELLER_EMAIL"})
        self.assertEqual(bad(LEGAL_SELLER_COUNTRY="Netherlands"), {"LEGAL_SELLER_COUNTRY"})
        self.assertEqual(bad(LEGAL_SELLER_PHONE="0201234567"), {"LEGAL_SELLER_PHONE"})
        self.assertEqual(bad(LEGAL_SELLER_NAME="[not configured]"), {"LEGAL_SELLER_NAME"})
        self.assertEqual(bad(LEGAL_DELIVERY_DAYS="soon"), {"LEGAL_DELIVERY_DAYS"})
        self.assertEqual(bad(LEGAL_SELLER_KEY="a b"), {"LEGAL_SELLER_KEY"})
        self.assertEqual(bad(LEGAL_SELLER_VAT_ID=" nl 123.456.789 b01 "), set())

    def test_register_number_needs_kvk_or_registration(self):
        env = {k: v for k, v in GOOD.items() if k != "LEGAL_SELLER_KVK"}
        self.assertEqual({k for k, _ in lsc.validate(env)}, {"LEGAL_SELLER_KVK"})
        self.assertEqual(lsc.validate({**env, "LEGAL_SELLER_REGISTRATION": "HRB 12345"}), [])

    def test_cli_never_prints_values_and_exit_codes(self):
        with tempfile.TemporaryDirectory() as d:
            f = Path(d) / "s.env"
            f.write_text("LEGAL_SELLER_VAT_ID=NL999secretvalue\nLEGAL_SELLER_NAME=Acme\n")
            out = io.StringIO()
            with contextlib.redirect_stdout(out):
                self.assertEqual(lsc.main([str(f)]), 1)
            self.assertNotIn("secretvalue", out.getvalue())
            self.assertNotIn("Acme", out.getvalue())
            f.write_text("\n".join(f"{k}={v}" for k, v in GOOD.items()))
            with contextlib.redirect_stdout(io.StringIO()):
                self.assertEqual(lsc.main([str(f)]), 0)
            with contextlib.redirect_stderr(io.StringIO()):
                self.assertEqual(lsc.main([str(Path(d) / "missing")]), 2)

    def test_preflight_hint(self):
        self.assertIn("LEGAL_SELLER_NAME", pf.legal_seller_hint({}))
        self.assertIn("legal-seller.template.env", pf.legal_seller_hint({}))
        self.assertEqual(pf.legal_seller_hint(GOOD), "")


if __name__ == "__main__":
    unittest.main()
