import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "ops"))
import restart_readiness_check as r  # noqa: E402


class RestartReadiness(unittest.TestCase):
    def test_all_checks_pass(self):
        failed = [n for n, ok in r.checks() if not ok]
        self.assertEqual(failed, [])


if __name__ == "__main__":
    unittest.main()
