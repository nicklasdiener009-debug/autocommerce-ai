import io
import json
import sys
import tempfile
import time
import unittest
import urllib.error
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "ops"))
import daily_digest as dd  # noqa: E402

OK = {"open_exceptions": 0, "stock_holds": 0, "pending_approvals": 0, "support_inbox": 0,
      "webhook_failures": 0, "recon_discrepancies": 0, "recon_age_h": 1.0,
      "backup_age_h": 3.0, "oss_sales_eur": 100.0}


def level(**over):
    return dd.verdict(dd.judge({**OK, **over}))


class FakeResp(io.BytesIO):
    def __enter__(self): return self
    def __exit__(self, *a): return False


class JudgeTest(unittest.TestCase):
    def test_green(self): self.assertEqual(level(), "GREEN")
    def test_unknown_is_yellow(self):
        self.assertEqual(level(backup_age_h=None), "YELLOW")
        self.assertEqual(level(open_exceptions=None), "YELLOW")
    def test_exceptions(self):
        self.assertEqual(level(open_exceptions=3), "YELLOW")
        self.assertEqual(level(open_exceptions=10), "RED")
    def test_webhook_failure_red(self): self.assertEqual(level(webhook_failures=1), "RED")
    def test_recon(self):
        self.assertEqual(level(recon_discrepancies=2), "RED")
        self.assertEqual(level(recon_age_h=30), "YELLOW")
    def test_backup(self):
        self.assertEqual(level(backup_age_h=30), "YELLOW")
        self.assertEqual(level(backup_age_h=60), "RED")
    def test_oss(self):
        self.assertEqual(level(oss_sales_eur=8000), "YELLOW")
        self.assertEqual(level(oss_sales_eur=10000), "RED")


class CollectTest(unittest.TestCase):
    def test_non_local_api_refused(self):
        with self.assertRaises(ValueError):
            dd.check_local("https://example.com")

    def test_counts_and_get_only(self):
        seen = []
        def opener(req, timeout):
            seen.append((req.get_method(), req.full_url))
            return FakeResp(json.dumps({"count": 4}).encode())
        got = dd.fetch_counts("http://127.0.0.1:9000", "t", "s1", opener)
        self.assertEqual(set(got.values()), {4})
        self.assertTrue(all(m == "GET" for m, _ in seen))

    def test_api_down_is_unknown(self):
        def opener(req, timeout): raise urllib.error.URLError("down")
        self.assertEqual(set(dd.fetch_counts("http://127.0.0.1:1", None, None, opener).values()), {None})

    def test_list_fallback(self):
        self.assertEqual(dd.count_of({"holds": [1, 2]}, "holds"), 2)
        self.assertIsNone(dd.count_of({}, "holds"))


class FilesTest(unittest.TestCase):
    def test_main_end_to_end(self):
        with tempfile.TemporaryDirectory() as d:
            d = Path(d)
            (d / "bk").mkdir()
            (d / "bk" / "a.dump").write_text("x")
            (d / "recon.json").write_text(json.dumps({"discrepancies": []}))
            (d / "log").write_text("[checkout] ok\n")
            def opener(req, timeout): return FakeResp(b'{"count": 0}')
            rc = dd.main(["--out", str(d / "o.md"), "--backup-dir", str(d / "bk"),
                          "--recon-file", str(d / "recon.json"), "--log-file", str(d / "log"),
                          "--oss-sales-eur", "5"], opener=opener, now=time.time())
            self.assertEqual(rc, 0)
            self.assertEqual((d / "o.md.status").read_text().strip(), "GREEN")
            self.assertIn("| Open exceptions |", (d / "o.md").read_text())

    def test_missing_inputs_yellow(self):
        with tempfile.TemporaryDirectory() as d:
            def opener(req, timeout): return FakeResp(b'{"count": 0}')
            self.assertEqual(dd.main(["--out", str(Path(d) / "o.md")], opener=opener), 1)

    def test_log_failure_counted(self):
        with tempfile.NamedTemporaryFile("w", suffix=".log", delete=False) as f:
            f.write("[stripe-webhook] webhook.rejected a\nother\n")
        self.assertEqual(dd.webhook_failures(f.name), 1)


if __name__ == "__main__":
    unittest.main()
