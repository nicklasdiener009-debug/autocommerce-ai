import subprocess
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


class ModuleMapTest(unittest.TestCase):
    def test_pack_is_current_and_short(self):
        r = subprocess.run([sys.executable, str(ROOT / "scripts/org/module_map.py"), "--check"], capture_output=True, text=True)
        self.assertEqual(r.returncode, 0, r.stderr)
        lines = (ROOT / "docs/org/CONTEXT-PACK.md").read_text().count("\n")
        self.assertLessEqual(lines, 150)


if __name__ == "__main__":
    unittest.main()
