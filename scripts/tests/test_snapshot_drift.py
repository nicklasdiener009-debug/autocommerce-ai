import os
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "ops"))
import snapshot_drift  # noqa: E402


class DriftTest(unittest.TestCase):
    def test_no_change(self):
        self.assertEqual(snapshot_drift.drift({"a": "1"}, {"a": "1"}), [])

    def test_created_changed_deleted(self):
        out = snapshot_drift.drift({"a": "1", "b": "1", "c": "1"}, {"a": "2", "b": "1", "d": "x"})
        self.assertEqual(out, ["changed a", "deleted c", "created d"])


if __name__ == "__main__":
    unittest.main()
