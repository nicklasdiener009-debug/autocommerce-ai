"""Static migration safety checks (B182-03). The database part runs with --db."""
import os
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "ops"))
import migration_safety as ms  # noqa: E402


class IdempotencyTest(unittest.TestCase):
    def bad(self, sql, sibs=()):
        return ms.idempotency_problems(sql, list(sibs) or [sql])

    def test_guarded_statements_pass(self):
        for q in ['create table if not exists "a" ("id" text);', 'create index if not exists "i" on "a" ("id");',
                  'alter table "a" add column if not exists "c" text null;', 'drop table if exists "a" cascade;']:
            self.assertEqual(self.bad(q), [], q)

    def test_unguarded_statements_fail(self):
        for q in ['create table "a" ("id" text);', 'create index "i" on "a" ("id");', 'alter table "a" add column "c" text;',
                  'alter table "a" drop column "c";', "create function f() returns int as $$ select 1 $$;"]:
            self.assertTrue(self.bad(q), q)

    def test_trigger_needs_drop_first(self):
        t = 'create trigger "x_t" before update on "x" for each row execute function f();'
        self.assertTrue(self.bad(t))
        self.assertEqual(self.bad(t, ['drop trigger if exists "x_t" on "x";', t]), [])
        tt = 'create trigger "${t}_t" before update on "x" for each row execute function f();'
        self.assertEqual(self.bad(tt, ['drop trigger if exists "${t}_t" on "x";', tt]), [])


class LockTest(unittest.TestCase):
    def find(self, sql, created=()):
        return ms.lock_findings(sql, set(created), [sql])

    def test_findings(self):
        self.assertTrue(self.find("lock table a in access exclusive mode"))
        self.assertTrue(self.find('alter table "a" add column "c" text not null'))
        self.assertFalse(self.find('alter table "a" add column if not exists "c" text not null default 0'))
        self.assertTrue(self.find('alter table "a" alter column "c" type bigint'))
        self.assertTrue(self.find('update "a" set x = 1'))
        self.assertTrue(self.find('create index if not exists "i" on "a" ("c")', created=["a"]))
        self.assertFalse(self.find('create index if not exists "i" on "a" ("c")'))


class RepoTest(unittest.TestCase):
    def test_repo_migrations_are_idempotent(self):
        fails, _notes, n = ms.scan()
        self.assertEqual(fails, [])
        self.assertGreater(n, 100)

    def test_up_statements_ignore_down(self):
        text = "async up() {\n this.addSql(`select 1`)\n}\nasync down() {\n this.addSql(`drop table a`)\n}"
        self.assertEqual([q for _, q in ms.up_statements(text)], ["select 1"])


if __name__ == "__main__":
    unittest.main()
