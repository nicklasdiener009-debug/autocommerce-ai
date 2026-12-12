"""Static migration checks (AG-015-16). The database checks run with --db (see the script)."""
import os
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "ops"))
import migration_check as mc  # noqa: E402

GOOD = "export class Migration%s extends Migration {\n override async up() {}\n override async down() {}\n}\n"


def make(root, mod, ts, body=None, snapshot=True):
    d = os.path.join(root, mc.MODULES_REL, mod, "migrations")
    os.makedirs(d, exist_ok=True)
    with open(os.path.join(d, "Migration%s.ts" % ts), "w") as fh:
        fh.write(body if body is not None else GOOD % ts)
    if snapshot:
        open(os.path.join(d, ".snapshot-%s.json" % mod), "w").write("{}")


class StaticChecks(unittest.TestCase):
    def test_repo_migrations_are_clean(self):
        self.assertEqual(mc.static_problems(), [])

    def test_clean_tree(self):
        with tempfile.TemporaryDirectory() as r:
            make(r, "a", "20261201000000")
            make(r, "b", "20261201000001")
            self.assertEqual(mc.static_problems(r), [])

    def test_duplicate_timestamp_across_modules(self):
        with tempfile.TemporaryDirectory() as r:
            make(r, "a", "20261201000000")
            make(r, "b", "20261201000000")
            self.assertTrue(any("used 2 times" in p for p in mc.static_problems(r)))

    def test_missing_down_and_wrong_class(self):
        with tempfile.TemporaryDirectory() as r:
            make(r, "a", "20261201000000", "export class Migration20261201000009 extends Migration { async up() {} }")
            probs = mc.static_problems(r)
            self.assertTrue(any("class name" in p for p in probs))
            self.assertTrue(any("no down()" in p for p in probs))

    def test_missing_snapshot(self):
        with tempfile.TemporaryDirectory() as r:
            make(r, "a", "20261201000000", snapshot=False)
            self.assertTrue(any("snapshot" in p for p in mc.static_problems(r)))

    def test_module_names_resolve(self):
        names = mc.module_names()
        self.assertEqual(names["support"], "support")
        self.assertEqual(names["governance"], "governance")  # alias of GOVERNANCE_PORT_KEY
        self.assertEqual(names["notifications"], "ac_notifications")


if __name__ == "__main__":
    unittest.main()
