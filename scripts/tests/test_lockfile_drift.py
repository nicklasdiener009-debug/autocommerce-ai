"""Unit tests for scripts/ops/lockfile_drift.py (B168-06)."""

import json
import shutil
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent.parent
sys.path.insert(0, str(ROOT / "scripts" / "ops"))

import lockfile_drift as ld  # noqa: E402

LOCK = """lockfileVersion: '9.0'

overrides:
  '@types/react': ^19.3.0

importers:

  .:
    devDependencies:
      prettier:
        specifier: ^3.2.5
        version: 3.10.1

  apps/backend:
    dependencies:
      '@medusajs/medusa':
        specifier: 2.23.1
        version: 2.23.1(foo@1)
      '@medusajs/ui':
        specifier: 4.3.1
        version: 4.3.1

  apps/storefront:
    dependencies:
      '@types/react':
        specifier: ^19.3.0
        version: 19.3.3

packages:
"""


def make(root: Path, lock=LOCK, backend=None, config="export default {}\n"):
    (root / "apps/backend").mkdir(parents=True)
    (root / "apps/storefront").mkdir(parents=True)
    (root / "pnpm-lock.yaml").write_text(lock)
    (root / "package.json").write_text(json.dumps({"packageManager": "pnpm@10.28.0", "devDependencies": {"prettier": "^3.2.5"}}))
    (root / "apps/backend/package.json").write_text(json.dumps(backend or {"dependencies": {"@medusajs/medusa": "2.23.1", "@medusajs/ui": "4.3.1"}}))
    (root / "apps/storefront/package.json").write_text(json.dumps({"dependencies": {"@types/react": "^19"}}))
    (root / "apps/backend/medusa-config.ts").write_text(config)


class DriftTest(unittest.TestCase):
    def setUp(self):
        self.d = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.d, True)

    def test_clean_repo_and_override_rewrite(self):
        make(self.d)
        self.assertEqual(ld.check(self.d), [])

    def test_package_json_changed_without_lockfile(self):
        make(self.d, backend={"dependencies": {"@medusajs/medusa": "2.24.0", "@medusajs/ui": "4.3.1"}})
        out = ld.check(self.d)
        self.assertTrue(any("@medusajs/medusa" in f and "2.24.0" in f for f in out), out)

    def test_range_and_mixed_versions(self):
        lock = LOCK.replace("specifier: 2.23.1", "specifier: ^2.23.1")
        make(self.d, lock=lock, backend={"dependencies": {"@medusajs/medusa": "^2.23.1", "@medusajs/ui": "4.3.1"}})
        self.assertTrue(any("not an exact version" in f for f in ld.check(self.d)))

    def test_enterprise_package_and_licence_key(self):
        lock = LOCK.replace("      '@medusajs/ui':", "      '@medusajs/rbac':\n        specifier: 2.23.1\n        version: 2.23.1\n      '@medusajs/ui':")
        make(self.d, lock=lock, backend={"dependencies": {"@medusajs/medusa": "2.23.1", "@medusajs/rbac": "2.23.1", "@medusajs/ui": "4.3.1"}})
        self.assertTrue(any("Enterprise package @medusajs/rbac" in f for f in ld.check(self.d)))
        d2 = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, d2, True)
        make(d2, config='const x = { licenseKey: process.env.X }\nlicense_key\n')
        self.assertTrue(any("D-017" in f for f in ld.check(d2)))

    def test_unknown_lockfile_version(self):
        make(self.d, lock=LOCK.replace("'9.0'", "'10.0'"))
        self.assertTrue(any("lockfileVersion" in f for f in ld.check(self.d)))

    def test_real_repo_has_no_drift(self):
        self.assertEqual(ld.check(ROOT), [])


if __name__ == "__main__":
    unittest.main()
