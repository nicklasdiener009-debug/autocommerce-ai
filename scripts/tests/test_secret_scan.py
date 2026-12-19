import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

SCRIPT = Path(__file__).resolve().parents[1] / "ops" / "secret_scan.py"


def run(root: Path):
    return subprocess.run(
        [sys.executable, "-I", str(SCRIPT), "--root", str(root)],
        capture_output=True, text=True,
    )


class SecretScanTest(unittest.TestCase):
    def repo(self, name: str, text: str) -> Path:
        d = Path(tempfile.mkdtemp())
        subprocess.run(["git", "init", "-q", str(d)], check=True)
        (d / name).write_text(text)
        subprocess.run(["git", "-C", str(d), "add", "."], check=True)
        return d

    def test_clean_repo_passes(self):
        r = run(self.repo("a.txt", "nothing here\n"))
        self.assertEqual(r.returncode, 0)
        self.assertIn("0 hit", r.stdout)

    def test_hit_reports_location_not_value(self):
        fake = "sk_" + "live_" + "A" * 24
        r = run(self.repo("a.env", f"KEY={fake}\n"))
        self.assertEqual(r.returncode, 1)
        self.assertIn("stripe_live_key\ta.env:1", r.stdout)
        self.assertNotIn(fake, r.stdout + r.stderr)


if __name__ == "__main__":
    unittest.main()
