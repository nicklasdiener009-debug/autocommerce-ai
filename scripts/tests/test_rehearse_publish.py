import csv
import io
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "ops"))
import rehearse_publish as rp  # noqa: E402


class RehearsePublishTest(unittest.TestCase):
    def test_feed_matches_mapping_columns(self):
        rows = list(csv.DictReader(io.StringIO(rp.feed_csv())))
        self.assertEqual(len(rows), 1)
        self.assertTrue(set(rp.MAPPING.values()) <= set(rows[0]))
        self.assertEqual(rows[0]["net_price"], "11,50")

    def test_supplier_config_is_an_upload_csv_feed(self):
        c = rp.supplier_config()
        self.assertEqual((c["integration_type"], c["feed"]), ("csv_feed", {"kind": "upload"}))

    def test_two_different_admins_are_required(self):
        import os
        keep = dict(os.environ)
        try:
            os.environ.update(ADMIN_A_EMAIL="a@x.test", ADMIN_A_PASSWORD="p", ADMIN_B_EMAIL="a@x.test", ADMIN_B_PASSWORD="p")
            self.assertEqual(rp.main([]), 2)
        finally:
            os.environ.clear()
            os.environ.update(keep)


if __name__ == "__main__":
    unittest.main()
