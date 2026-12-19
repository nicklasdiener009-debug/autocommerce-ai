import sys
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "ops"))
import dns_records as d  # noqa: E402

ARGS = ["--domain", "shop.example.com", "--spf-include", "spf.prov.example",
        "--dkim-selector", "s1", "--dkim-target", "s1.dk.prov.example",
        "--return-path-host", "bounce", "--return-path-target", "rp.prov.example",
        "--dmarc-rua", "dmarc@shop.example.com"]


class DnsRecordsTest(unittest.TestCase):
    def recs(self, **kw):
        base = dict(domain="shop.example.com", spf_include="spf.prov.example", dkim_selector="s1",
                    dkim_target="s1.dk.prov.example", rp_host="bounce", rp_target="rp.prov.example",
                    dmarc_rua="dmarc@shop.example.com")
        base.update(kw)
        return d.build_records(**base)

    def test_exact_records(self):
        r = {x.name: x for x in self.recs()}
        self.assertEqual(r["shop.example.com"].value, "v=spf1 include:spf.prov.example ~all")
        self.assertEqual(r["s1._domainkey.shop.example.com"].rtype, "CNAME")
        self.assertEqual(r["_dmarc.shop.example.com"].value,
                         "v=DMARC1; p=none; rua=mailto:dmarc@shop.example.com; adkim=s; aspf=s; pct=100")
        self.assertIn("bounce.shop.example.com", r)

    def test_missing_provider_values_are_placeholders_not_guesses(self):
        recs = d.build_records("shop.example.com", None, None, None, None, None, None)
        self.assertTrue(all(d.PLACEHOLDER in x.name + x.value for x in recs if x.rtype == "CNAME"))
        self.assertIn(d.PLACEHOLDER, recs[0].value)

    def test_bad_policy_rejected(self):
        with self.assertRaises(ValueError):
            self.recs(dmarc_policy="all")
        with self.assertRaises(ValueError):
            self.recs(spf_all="+all")

    def test_domain_from_mail_from(self):
        self.assertEqual(d.domain_from_mail_from("AutoCommerce <no-reply@Shop.Example.com>"), "shop.example.com")
        self.assertIsNone(d.domain_from_mail_from("nonsense"))

    def test_judge_statuses(self):
        spf = self.recs()[0]
        self.assertEqual(d.judge(spf, []), "MISSING")
        self.assertEqual(d.judge(spf, ['"v=spf1 include:spf.prov.example -all"']), "PRESENT")
        self.assertEqual(d.judge(spf, ['"v=spf1 include:other.example ~all"']), "MISMATCH")
        self.assertIn("more than one", d.judge(spf, ['"v=spf1 -all"', '"v=spf1 include:spf.prov.example ~all"']))
        dm = self.recs()[2]
        self.assertEqual(d.judge(dm, ['"v=DMARC1; p=reject"']), "PRESENT")
        dk = self.recs()[1]
        self.assertEqual(d.judge(dk, ["s1.dk.prov.example."]), "PRESENT")
        self.assertEqual(d.judge(dk, ["x.example."]), "MISMATCH")

    def test_cli_print_and_errors(self):
        self.assertEqual(d.main(ARGS), 0)
        self.assertEqual(d.main(["--domain", "not a domain"]), 2)
        self.assertEqual(d.main(ARGS + ["--spf-include", "x;rm -rf"]), 2)

    def test_check_uses_dig_and_fails_on_missing(self):
        with mock.patch.object(d.shutil, "which", return_value="/usr/bin/dig"), \
                mock.patch.object(d, "dig", return_value=[]):
            self.assertEqual(d.main(ARGS + ["--check"]), 1)

    def test_check_passes_when_all_present(self):
        answers = {"shop.example.com": ['"v=spf1 include:spf.prov.example ~all"'],
                   "s1._domainkey.shop.example.com": ["s1.dk.prov.example."],
                   "_dmarc.shop.example.com": ['"v=DMARC1; p=none"'],
                   "bounce.shop.example.com": ["rp.prov.example."]}
        with mock.patch.object(d.shutil, "which", return_value="/usr/bin/dig"), \
                mock.patch.object(d, "dig", side_effect=lambda n, t, r: answers[n]):
            self.assertEqual(d.main(ARGS + ["--check"]), 0)


if __name__ == "__main__":
    unittest.main()
