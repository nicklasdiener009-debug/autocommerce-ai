import copy, importlib.util, json, tempfile, unittest
from pathlib import Path

_p = Path(__file__).resolve().parents[1] / "ops" / "validate_store_config.py"
_s = importlib.util.spec_from_file_location("vsc", _p)
vsc = importlib.util.module_from_spec(_s)
_s.loader.exec_module(vsc)

GOOD = {"stores": [{
    "store_id": "s1", "payment_mode": "test", "mail_from": "Shop <shop@shop-one.nl>",
    "markets": [
        {"country": "nl", "currency": "eur", "locale": "nl-NL", "vat_bp": 2100,
         "shipping": {"amount_minor": 495, "free_from_minor": 5000}},
        {"country": "de", "currency": "eur", "locale": "de-DE", "vat_bp": 1900,
         "shipping": {"amount_minor": 595, "free_from_minor": 5000}}]}]}
ENV = {"LEGAL_SELLER_NAME": "A", "LEGAL_SELLER_ADDRESS": "B", "LEGAL_SELLER_EMAIL": "a@b.nl",
       "LEGAL_SELLER_PHONE": "1", "LEGAL_SELLER_VAT_ID": "x", "LEGAL_SELLER_REGISTER": "r",
       "LEGAL_SELLER_KVK": "k", "LEGAL_SELLER_REPRESENTATIVE": "p"}


def mut(fn):
    c = copy.deepcopy(GOOD)
    fn(c["stores"][0])
    return c


def statuses(cfg, env=None, live=False):
    return [(s, m) for s, _, m in vsc.validate(cfg, env, live)]


class T(unittest.TestCase):
    def blocks(self, cfg, text, env=None):
        self.assertTrue(any(s == "BLOCK" and text in m for s, m in statuses(cfg, env)), statuses(cfg, env))

    def test_good_is_clean(self):
        self.assertEqual(statuses(GOOD, ENV), [])

    def test_empty_and_bad_shape(self):
        self.blocks({}, "stores")
        self.blocks({"stores": ["x"]}, "object")

    def test_duplicate_store(self):
        c = copy.deepcopy(GOOD); c["stores"].append(copy.deepcopy(c["stores"][0]))
        self.blocks(c, "duplicate store_id")

    def test_payment_mode(self):
        self.blocks(mut(lambda s: s.update(payment_mode="live")), "without owner approval")
        self.assertEqual([s for s, _ in statuses(mut(lambda s: s.update(payment_mode="live")), None, True)], ["WARN"])
        self.blocks(mut(lambda s: s.update(payment_mode="x")), "payment_mode")

    def test_mail(self):
        self.blocks(mut(lambda s: s.pop("mail_from")), "mail_from missing")
        self.blocks(mut(lambda s: s.update(mail_from="nope")), "not an e-mail")
        self.assertIn("WARN", [s for s, _ in statuses(mut(lambda s: s.update(mail_from="a@example.com")))])

    def test_shared_sender_warns(self):
        c = copy.deepcopy(GOOD); b = copy.deepcopy(c["stores"][0]); b["store_id"] = "s2"; c["stores"].append(b)
        self.assertTrue(any(s == "WARN" and "shared" in m for s, m in statuses(c)))

    def test_market_contradictions(self):
        self.blocks(mut(lambda s: s["markets"][0].update(currency="usd")), "contradicts the market")
        self.blocks(mut(lambda s: s["markets"][0].update(locale="de-DE")), "contradicts the market")
        self.blocks(mut(lambda s: s["markets"][0].update(locale="nl")), "locale must")
        self.blocks(mut(lambda s: s["markets"].append(copy.deepcopy(s["markets"][0]))), "duplicate market")
        self.blocks(mut(lambda s: s.update(markets=[])), "at least one market")

    def test_vat(self):
        self.blocks(mut(lambda s: s["markets"][0].update(vat_bp=0)), "vat_bp")
        self.blocks(mut(lambda s: s["markets"][0].update(vat_bp=True)), "vat_bp")
        self.assertTrue(any(s == "WARN" and "D-021" in m for s, m in
                            statuses(mut(lambda s: s["markets"][0].update(vat_bp=900)))))

    def test_shipping(self):
        self.blocks(mut(lambda s: s["markets"][0].update(shipping={"amount_minor": 4.95, "free_from_minor": 5000})), "integer")
        self.blocks(mut(lambda s: s["markets"][0].update(shipping={"amount_minor": 495, "free_from_minor": 400})), "threshold not above")
        self.blocks(mut(lambda s: s["markets"][0].update(shipping={"amount_minor": 0, "free_from_minor": 5000})), "free rate")
        self.assertTrue(any(s == "WARN" and "D-045" in m for s, m in
                            statuses(mut(lambda s: s["markets"][0].update(shipping={"amount_minor": 500, "free_from_minor": 5000})))))

    def test_legal_env(self):
        e = dict(ENV); del e["LEGAL_SELLER_NAME"]; del e["LEGAL_SELLER_KVK"]
        self.blocks(GOOD, "LEGAL_SELLER_NAME", e)
        self.assertTrue(any(s == "WARN" and "KVK" in m for s, m in statuses(GOOD, e)))
        self.blocks(mut(lambda s: s.update(legal_env_prefix="bad")), "legal_env_prefix", ENV)

    def test_cli_no_values_printed(self):
        import contextlib, io
        with tempfile.TemporaryDirectory() as d:
            cp, ep = Path(d, "c.json"), Path(d, "e")
            cp.write_text(json.dumps(GOOD)); ep.write_text("LEGAL_SELLER_NAME=SECRETVALUE\n")
            out = io.StringIO()
            with contextlib.redirect_stdout(out):
                rc = vsc.main([str(cp), "--env-file", str(ep)])
            self.assertEqual(rc, 1)
            self.assertNotIn("SECRETVALUE", out.getvalue())
            self.assertEqual(vsc.main([str(Path(d, "missing.json"))]), 2)


if __name__ == "__main__":
    unittest.main()
