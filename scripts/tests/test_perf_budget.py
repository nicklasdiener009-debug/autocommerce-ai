import json, subprocess, sys, unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


class PerfBudgetFiles(unittest.TestCase):
    def test_budgets_cover_every_route(self):
        b = json.loads((ROOT / "scripts/perf/budgets.json").read_text())
        self.assertEqual(sorted(b), ["cart", "checkout", "home", "product"])
        for v in b.values():
            self.assertGreater(v["js_gzip_kb"], 0)
            self.assertGreater(v["css_gzip_kb"], 0)

    def test_script_without_build_exits_2(self):
        if (ROOT / "apps/storefront/.next/build-manifest.json").exists():
            self.skipTest("a build exists")
        r = subprocess.run([sys.executable, str(ROOT / "scripts/perf/budget.py")], capture_output=True)
        self.assertEqual(r.returncode, 2)


if __name__ == "__main__":
    unittest.main()
