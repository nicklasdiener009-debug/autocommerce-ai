import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "ops"))
import log_noise_check as m  # noqa: E402


class LogNoiseCheck(unittest.TestCase):
    def make(self, code: str, doc: str) -> Path:
        d = Path(tempfile.mkdtemp())
        (d / "apps/backend/src").mkdir(parents=True)
        (d / "docs/operations").mkdir(parents=True)
        (d / "apps/backend/src/a.ts").write_text(code)
        (d / "docs/operations/alert-rules.md").write_text(doc)
        return d

    def test_ok(self):
        d = self.make('formatLog("s", "e.failed", {})', "`[s] e.failed`")
        self.assertEqual(m.check(d, 40), [])

    def test_missing_event(self):
        d = self.make('formatLog("s", "e.failed", {})', "`[s] gone.event`")
        self.assertEqual(len(m.check(d, 40)), 1)

    def test_noisy_scope(self):
        d = self.make('formatLog("s", "a", {}) formatLog("s", "b", {})', "")
        self.assertEqual(len(m.check(d, 1)), 1)


if __name__ == "__main__":
    unittest.main()
