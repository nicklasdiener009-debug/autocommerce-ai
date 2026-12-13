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


def mig(ts, up, down="this.addSql(`select 1`)"):
    return "export class Migration%s extends Migration {\n override async up() {\n%s\n }\n override async down() {\n%s\n }\n}\n" % (ts, up, down)


class SafetyChecks(unittest.TestCase):
    """B143-04: destructive SQL needs a guard comment; lock-heavy SQL is listed."""

    def test_repo_has_no_unguarded_destructive_sql(self):
        problems, _warnings = mc.safety_findings()
        self.assertEqual(problems, [])

    def test_destructive_statements_fail_without_guard(self):
        stmts = [
            'this.addSql(`drop table if exists "a";`)',
            'this.addSql(`alter table "a" drop column "b";`)',
            'this.addSql(`truncate table "a";`)',
            'this.addSql(`delete from "a" where x = 1;`)',
            'this.addSql(`alter table "a" alter column "b" type text;`)',
            'this.addSql(`alter table "a" rename column "b" to "c";`)',
        ]
        for i, stmt in enumerate(stmts):
            with tempfile.TemporaryDirectory() as r:
                make(r, "a", "2026120100000%d" % i, mig("2026120100000%d" % i, stmt))
                probs, _ = mc.safety_findings(r)
                self.assertEqual(len(probs), 1, stmt)
                self.assertIn("destructive", probs[0])

    def test_guard_comment_and_down_are_allowed(self):
        with tempfile.TemporaryDirectory() as r:
            up = '// migration-safety: table never held data (B000)\nthis.addSql(`drop table if exists "a";`)'
            make(r, "a", "20261201000000", mig("20261201000000", up, 'this.addSql(`drop table "a";`)'))
            self.assertEqual(mc.safety_findings(r)[0], [])

    def test_truncate_triggers_are_not_destructive(self):
        with tempfile.TemporaryDirectory() as r:
            up = 'this.addSql(`create trigger "t_no_truncate" before truncate on "t" for each statement execute function f();`)'
            make(r, "a", "20261201000000", mig("20261201000000", up))
            self.assertEqual(mc.safety_findings(r), ([], []))

    def test_lock_heavy_statements_are_warnings(self):
        with tempfile.TemporaryDirectory() as r:
            up = "\n".join([
                'this.addSql(`create table if not exists "fresh" (id text);`)',
                'this.addSql(`create index if not exists "i1" on "fresh" (id);`)',
                'this.addSql(`create index if not exists "i2" on "old" (id);`)',
                'this.addSql(`create index concurrently if not exists "i3" on "old" (id);`)',
                'this.addSql(`alter table "old" add column "c" text not null;`)',
                'this.addSql(`alter table "old" add column "d" text not null default \'x\';`)',
                'this.addSql(`alter table "old" alter column "e" set not null;`)',
                'this.addSql(`alter table "old" add constraint "k" check (x > 0);`)',
                'this.addSql(`alter table "old" add constraint "k2" check (x > 0) not valid;`)',
            ])
            make(r, "a", "20261201000000", mig("20261201000000", up))
            probs, warns = mc.safety_findings(r)
            self.assertEqual(probs, [])
            self.assertEqual(len(warns), 4, warns)
            joined = "\n".join(warns)
            self.assertIn("CREATE INDEX on existing table old", joined)
            self.assertIn("ADD COLUMN NOT NULL without DEFAULT", joined)
            self.assertIn("SET NOT NULL", joined)
            self.assertIn("without NOT VALID", joined)
            self.assertNotIn("fresh", joined)

    def test_guard_comment_silences_a_lock_warning(self):
        with tempfile.TemporaryDirectory() as r:
            up = "\n".join([
                "// migration-safety: pre-launch table, no production rows",
                'this.addSql(`create index if not exists "i2" on "old" (id);`)',
                'this.addSql(`create index if not exists "i4" on "old" (x);`)',
            ])
            make(r, "a", "20261201000000", mig("20261201000000", up))
            probs, warns = mc.safety_findings(r)
            self.assertEqual(probs, [])
            self.assertEqual(len(warns), 0, warns)

    def test_real_migrations_have_no_unjustified_warnings(self):
        probs, warns = mc.safety_findings()
        self.assertEqual((probs, warns), ([], []))


if __name__ == "__main__":
    unittest.main()
