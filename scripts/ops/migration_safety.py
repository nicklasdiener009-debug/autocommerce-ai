#!/usr/bin/env python3
"""Migration safety (B182-03): idempotency and lock-risk of every migration.

Static (no database, run by CI through scripts/tests/test_migration_safety.py):
  * every statement in up() must be re-runnable: create table/index with IF NOT EXISTS,
    add column IF NOT EXISTS, drop ... IF EXISTS, create function OR REPLACE,
    create trigger preceded by drop trigger IF EXISTS
  * lock-risk findings (reported as NOTE, not failure; see docs/operations/migration-safety.md):
    LOCK TABLE, ADD COLUMN NOT NULL without default, ALTER COLUMN TYPE / SET NOT NULL,
    UPDATE / DELETE / TRUNCATE, DROP in up(), CREATE INDEX on a table created by an earlier migration.
    An accepted exception needs a `-- safety: <reason>` comment on the line above the addSql.

With --db (throwaway Postgres, needs `pnpm install`, see migration_check.py for env):
  fresh migrate, seed one row in every custom table, forget that custom migrations ran
  (delete their rows from mikro_orm_migrations), run `medusa db:migrate` a second time so
  every up() executes again over seeded data. Schema fingerprint, row counts and ids must be
  unchanged.

    python3 scripts/ops/migration_safety.py [--db] [--report PATH]
"""
from __future__ import annotations

import argparse
import os
import re
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import migration_check as mc  # noqa: E402

ROOT = mc.ROOT
SQL_RE = re.compile(r"addSql\(\s*(`(?:[^`\\]|\\.)*`|\"(?:[^\"\\]|\\.)*\"|'(?:[^'\\]|\\.)*')\s*\)", re.S)


def up_statements(text: str) -> list[tuple[int, str]]:
    """(line number, sql) for every addSql inside up()."""
    m = re.search(r"async\s+up\s*\(", text)
    if not m:
        return []
    d = re.search(r"async\s+down\s*\(", text)
    end = d.start() if d and d.start() > m.start() else len(text)
    body = text[m.start():end]
    out = []
    for s in SQL_RE.finditer(body):
        line = text.count("\n", 0, m.start() + s.start()) + 1
        out.append((line, s.group(1)[1:-1]))
    return out


def has_safety_comment(text: str, line: int) -> bool:
    lines = text.splitlines()
    return any("safety:" in lines[i] for i in range(max(0, line - 3), min(len(lines), line)))


def idempotency_problems(sql: str, siblings: list[str]) -> list[str]:
    s = " ".join(sql.split())
    low = s.lower()
    bad = []
    if re.match(r"create table (?!if not exists)", low):
        bad.append("create table without IF NOT EXISTS")
    if re.match(r"create (unique )?index (?!if not exists)", low):
        bad.append("create index without IF NOT EXISTS")
    if re.search(r"add column (?!if not exists)", low):
        bad.append("add column without IF NOT EXISTS")
    if re.search(r"\bdrop (column|constraint|index|table|trigger)\b(?! if exists)", low):
        bad.append("drop without IF EXISTS")
    if re.match(r"create (?!or replace)(function|view)", low):
        bad.append("create function/view without OR REPLACE")
    if re.match(r"create trigger", low):
        name = re.search(r'create trigger "?([\w${}]+)"?', low)
        if not name or not any("drop trigger if exists" in x.lower() and name.group(1) in x.lower() for x in siblings):
            bad.append("create trigger without a preceding drop trigger IF EXISTS")
    if re.match(r"create (extension|schema|type)\b(?! if not exists)", low) and "or replace" not in low:
        bad.append("create extension/schema/type without IF NOT EXISTS")
    return bad


def lock_findings(sql: str, created_before: set[str], siblings: list[str]) -> list[str]:
    s = " ".join(sql.split())
    low = s.lower()
    out = []
    if re.search(r"add constraint", low) and not re.search(r"drop constraint if exists", " ".join(siblings).lower()):
        out.append("ADD CONSTRAINT not re-runnable (no drop constraint IF EXISTS before it); safe only because Medusa wraps a migration in one transaction")
    if low.startswith("lock table"):
        out.append("LOCK TABLE")
    if re.search(r"add column [^;]*\bnot null\b(?![^;]*\bdefault\b)", low):
        out.append("ADD COLUMN NOT NULL without default (fails or rewrites on a populated table)")
    if re.search(r"alter column [^;]*(\btype\b|set not null)", low):
        out.append("ALTER COLUMN TYPE/SET NOT NULL (full rewrite or scan under ACCESS EXCLUSIVE)")
    if re.match(r"(update|delete from|truncate)\b", low):
        out.append("data rewrite (%s)" % low.split()[0].upper())
    if re.match(r"alter table[^;]*\bdrop column\b", low) or re.match(r"drop table\b", low):
        out.append("destructive DROP in up()")
    m = re.match(r"create (unique )?index (?:if not exists )?\"?\w+\"? on \"?(\w+)\"?", low)
    if m and m.group(2) in created_before:
        out.append("CREATE INDEX on existing table %s (blocks writes; use CONCURRENTLY outside a transaction)" % m.group(2))
    return out


def scan(root: str = ROOT) -> tuple[list[str], list[str], int]:
    """(failures, notes, statements scanned). Files in timestamp order across modules."""
    files = sorted(mc.migration_files(root), key=lambda f: f[1])
    created: set[str] = set()
    fails: list[str] = []
    notes: list[str] = []
    n = 0
    for _mod, _ts, rel in files:
        with open(os.path.join(root, rel), encoding="utf-8") as fh:
            text = fh.read()
        stmts = up_statements(text)
        sqls = [q for _, q in stmts]
        new_tables: set[str] = set()
        for line, q in stmts:
            n += 1
            ok = has_safety_comment(text, line)
            for b in idempotency_problems(q, sqls):
                if not ok:
                    fails.append("%s:%d %s" % (rel, line, b))
            for f in lock_findings(q, created, sqls):
                if not ok:
                    notes.append("%s:%d %s" % (rel, line, f))
            t = re.match(r"create table (?:if not exists )?\"?(\w+)\"?", " ".join(q.split()).lower())
            if t:
                new_tables.add(t.group(1))
        created |= new_tables
    return fails, notes, n


def rerunnable(root: str) -> tuple[list[str], list[str]]:
    """(re-runnable stamps, stamps with an unguarded ADD CONSTRAINT). The second group is
    excluded from the second run: it cannot re-run by design (one-shot, transactional)."""
    ok, once = [], []
    for _m, ts, rel in mc.migration_files(root):
        with open(os.path.join(root, rel), encoding="utf-8") as fh:
            sqls = [q for _, q in up_statements(fh.read())]
        guarded = " ".join(sqls).lower()
        one_shot = any(re.search(r"add constraint", " ".join(q.split()).lower()) for q in sqls) and "drop constraint if exists" not in guarded
        (once if one_shot else ok).append("Migration" + ts)
    return ok, once


def db_check(root: str, admin_url: str, keep: bool) -> list[str]:
    ck = mc.Checker(root, "origin/main", admin_url, keep)
    files = mc.migration_files(root)
    stamps, once = rerunnable(root)
    try:
        url = ck.new_db("idem")
        ck.medusa(["db:migrate"], url)
        fp = mc.fingerprint(url)
        mine = set()
        for _m, _t, rel in files:
            with open(os.path.join(root, rel), encoding="utf-8") as fh:
                mine |= set(re.findall(r'create table if not exists "(\w+)"', fh.read()))
        seeded, skipped = mc.seed_sql(url, sorted(mine & set(ck.tables_of(url, []))))
        counts = {t: int(mc._psql(url, 'select count(*) from "%s"' % t)) for t in seeded}
        ids = {t: mc._psql(url, 'select id::text from "%s" order by 1' % t) for t in seeded}
        quoted = ",".join("'%s'" % s for s in stamps)
        mc._psql(url, "delete from mikro_orm_migrations where name in (%s)" % quoted)
        ck.medusa(["db:migrate"], url)
        rec = set(mc._psql(url, "select name from mikro_orm_migrations").splitlines())
        missing = [s for s in stamps if s not in rec]  # one-shot ones stay recorded
        if missing:
            ck.fail("second run did not record: " + ", ".join(missing))
        if mc.fingerprint(url) != fp:
            ck.fail("second run changed the schema:\n  " + "\n  ".join(mc._diff(fp, mc.fingerprint(url))))
        for t in seeded:
            if int(mc._psql(url, 'select count(*) from "%s"' % t)) != counts[t] or mc._psql(url, 'select id::text from "%s" order by 1' % t) != ids[t]:
                ck.fail("second run changed rows of %s" % t)
        print("db idempotency: %d migrations re-run over %d seeded tables (%d skipped); %d one-shot migrations (unguarded ADD CONSTRAINT) not re-run" % (len(stamps), len(seeded), len(skipped), len(once)))
    finally:
        if not keep:
            for db in ck.dbs:
                try:
                    mc._psql(admin_url, 'drop database if exists "%s"' % db)
                except Exception:
                    pass
    return ck.failures


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--db", action="store_true")
    ap.add_argument("--keep-dbs", action="store_true")
    ap.add_argument("--report", help="write findings to this file")
    a = ap.parse_args(argv)
    fails, notes, n = scan()
    for f in fails:
        print("FAIL:", f)
    print("static: %s (%d up() statements, %d lock notes)" % ("FAIL" if fails else "ok", n, len(notes)))
    if a.report:
        with open(a.report, "w", encoding="utf-8") as fh:
            fh.write("\n".join(["FAIL " + f for f in fails] + ["NOTE " + x for x in notes]) + "\n")
    rc = 1 if fails else 0
    if a.db:
        admin = os.environ.get("ADMIN_DATABASE_URL") or "postgres://postgres:%s@localhost:5432/postgres" % os.environ.get("DB_PASSWORD", "postgres")
        rc |= 1 if db_check(ROOT, admin, a.keep_dbs) else 0
        print("RESULT:", "FAIL" if rc else "OK")
    return rc


if __name__ == "__main__":
    sys.exit(main())
