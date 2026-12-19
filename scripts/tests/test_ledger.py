import json
import os
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "org"))
import ledger  # noqa: E402


class LedgerTest(unittest.TestCase):
    def setUp(self):
        self.d = tempfile.TemporaryDirectory()
        os.environ["AC_LEDGER"] = os.path.join(self.d.name, "l.jsonl")

    def tearDown(self):
        del os.environ["AC_LEDGER"]
        self.d.cleanup()

    def test_append_writes_one_json_line(self):
        ledger.append("DONE", "B1", ["sha=abc", "br=task/B1"])
        rows = [json.loads(x) for x in ledger.lines()]
        self.assertEqual(len(rows), 1)
        self.assertEqual((rows[0]["ev"], rows[0]["id"], rows[0]["sha"]), ("DONE", "B1", "abc"))
        self.assertRegex(rows[0]["t"], r"^\d{4}-\d\d-\d\dT\d\d:\d\dZ$")

    def test_tail_and_grep(self):
        for i in range(5):
            ledger.append("DONE", f"B{i}", [])
        self.assertEqual(len(ledger.tail(2)), 2)
        self.assertEqual(len(ledger.grep('"B3"')), 1)
        self.assertEqual(ledger.tail(), ledger.lines())


if __name__ == "__main__":
    unittest.main()
