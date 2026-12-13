#!/usr/bin/env python3
"""Migration check (AG-015-16): do all database migrations apply cleanly?

Static checks (no database, run by CI through scripts/tests/test_migration_check.py):
  * every Migration<14 digits>.ts has a matching class name, an up() and a down()
  * timestamps are unique across ALL modules. Medusa records migrations in one
    shared table (mikro_orm_migrations) by name, so two modules with the same
    timestamp can make one of them silently never run
  * every module with migrations has a .snapshot-*.json

Safety checks (B143-04, static, part of the default run):
  * destructive SQL in up() (DROP TABLE/COLUMN/SCHEMA, TRUNCATE, DELETE FROM,
    ALTER COLUMN ... TYPE, RENAME) fails unless a guard comment
    `// migration-safety: <reason>` stands within the 5 lines above it
  * lock-heavy SQL in up() is listed as a warning (exit code unchanged):
    CREATE INDEX without CONCURRENTLY on a table this migration did not create,
    ADD COLUMN ... NOT NULL without DEFAULT, SET NOT NULL, ADD CONSTRAINT
    without NOT VALID on an existing table. Medusa runs each migration in a
    transaction, where CONCURRENTLY is impossible, so these are review items
    (small tables today), see docs/ops/migrations.md

Database checks (--db, needs Postgres, throwaway databases only):
  1. fresh: `medusa db:migrate` on an empty database applies everything
  2. snapshots: `medusa db:generate` finds no model/migration drift
  3. down: rolling back every custom module returns the schema to the core-only
     schema (tables, columns, indexes, constraints, triggers, functions), and
     migrating again gives exactly the schema of step 1
  4. upgrade: migrate the base ref's migrations only, seed one row in every custom
     table, then migrate the rest: all seeded rows must survive

    python3 scripts/ops/migration_check.py                      # static only
    python3 scripts/ops/migration_check.py --db [--base-ref origin/main]

--db needs `pnpm install` done and, for the connection, ADMIN_DATABASE_URL (default
postgres://postgres:$DB_PASSWORD@localhost:5432/postgres) and a reachable Redis
(Medusa boots its locking provider). It creates and drops databases named
mig_check_*. Standard library only (scripts/ rule).
"""
from __future__ import annotations

import argparse
import contextlib
import os
import re
import shutil
import subprocess
import sys
import tempfile
from urllib.parse import urlsplit, urlunsplit

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
MODULES_REL = "apps/backend/src/modules"
BACKEND_REL = "apps/backend"
MIG_RE = re.compile(r"^Migration(\d{14})\.ts$")


# ---------------------------------------------------------------- static ----


def migration_files(root: str = ROOT) -> list[tuple[str, str, str]]:
    """(module_dir, timestamp, repo-relative path) for every migration file."""
    base = os.path.join(root, MODULES_REL)
    out = []
    if not os.path.isdir(base):
        return out
    for mod in sorted(os.listdir(base)):
        mdir = os.path.join(base, mod, "migrations")
        if not os.path.isdir(mdir):
            continue
        for name in sorted(os.listdir(mdir)):
            m = MIG_RE.match(name)
            if m:
                out.append((mod, m.group(1), "%s/%s/migrations/%s" % (MODULES_REL, mod, name)))
    return out


def static_problems(root: str = ROOT) -> list[str]:
    problems: list[str] = []
    files = migration_files(root)
    by_ts: dict[str, list[str]] = {}
    for mod, ts, rel in files:
        by_ts.setdefault(ts, []).append(rel)
        with open(os.path.join(root, rel), encoding="utf-8") as fh:
            src = fh.read()
        if not re.search(r"class\s+Migration%s\s+extends\s+Migration\b" % ts, src):
            problems.append("%s: class name must be Migration%s" % (rel, ts))
        if not re.search(r"\basync\s+up\s*\(", src):
            problems.append("%s: no up()" % rel)
        if not re.search(r"\basync\s+down\s*\(", src):
            problems.append("%s: no down()" % rel)
    for ts, rels in sorted(by_ts.items()):
        if len(rels) > 1:
            problems.append("timestamp %s used %d times: %s" % (ts, len(rels), ", ".join(rels)))
    base = os.path.join(root, MODULES_REL)
    for mod in sorted({m for m, _, _ in files}):
        mdir = os.path.join(base, mod, "migrations")
        if not any(n.startswith(".snapshot-") and n.endswith(".json") for n in os.listdir(mdir)):
            problems.append("%s/%s/migrations: missing .snapshot-*.json" % (MODULES_REL, mod))
    return problems


def module_names(root: str = ROOT) -> dict[str, str]:
    """module directory -> Medusa module name (the db:generate/db:rollback argument)."""
    src_dir = os.path.join(root, BACKEND_REL, "src")
    consts: dict[str, str] = {}
    const_re = re.compile(r"""export\s+const\s+([A-Z0-9_]+)\s*(?::\s*\w+)?=\s*(?:"([^"]+)"|([A-Z0-9_]+))""")
    for dirpath, _dirs, names in os.walk(src_dir):
        if "node_modules" in dirpath or "__tests__" in dirpath:
            continue
        for n in names:
            if n.endswith(".ts") and not n.endswith(".spec.ts"):
                with open(os.path.join(dirpath, n), encoding="utf-8") as fh:
                    for m in const_re.finditer(fh.read()):
                        consts.setdefault(m.group(1), m.group(2) or "@" + m.group(3))

    def resolve(ident: str, depth: int = 0) -> str | None:
        val = consts.get(ident)
        if val is None or depth > 3:
            return None
        return resolve(val[1:], depth + 1) if val.startswith("@") else val

    names_out: dict[str, str] = {}
    for mod in sorted({m for m, _, _ in migration_files(root)}):
        idx = os.path.join(root, BACKEND_REL, "src", "modules", mod, "index.ts")
        with open(idx, encoding="utf-8") as fh:
            m = re.search(r"Module\(\s*([A-Z0-9_]+)\s*,", fh.read())
        name = resolve(m.group(1)) if m else None
        if not name:
            raise SystemExit("cannot resolve the module name of %s" % idx)
        names_out[mod] = name
    return names_out


# -------------------------------------------------------------- database ----


def _run(cmd, env=None, cwd=None, check=True, input_text=None):
    res = subprocess.run(cmd, env=env, cwd=cwd, text=True, capture_output=True, input=input_text)
    if check and res.returncode != 0:
        tail = (res.stdout + res.stderr)[-3000:]
        raise RuntimeError("command failed (%s): %s\n%s" % (res.returncode, " ".join(cmd[:4]), tail))
    return res


def _psql(url: str, sql: str, tuples: bool = True) -> str:
    cmd = ["psql", url, "-v", "ON_ERROR_STOP=1", "-X", "-q"]
    if tuples:
        cmd += ["-At"]
    cmd += ["-c", sql]
    return _run(cmd).stdout


FINGERPRINT_SQL = """
select 'col|' || table_name || '|' || column_name || '|' || data_type || '|' || is_nullable || '|' || coalesce(column_default, '')
  from information_schema.columns where table_schema = 'public'
union all select 'idx|' || tablename || '|' || indexdef from pg_indexes where schemaname = 'public'
union all select 'con|' || conrelid::regclass::text || '|' || conname || '|' || pg_get_constraintdef(oid)
  from pg_constraint where connamespace = 'public'::regnamespace
union all select 'trg|' || tgrelid::regclass::text || '|' || tgname
  from pg_trigger where not tgisinternal
union all select 'fn|' || proname || '|' || pg_get_function_identity_arguments(oid)
  from pg_proc where pronamespace = 'public'::regnamespace
union all select 'type|' || typname from pg_type t join pg_namespace n on n.oid = t.typnamespace
  where n.nspname = 'public' and t.typtype in ('e', 'd')
order by 1
"""


def fingerprint(url: str) -> list[str]:
    # Medusa column defaults that embed a per-database random ULID are masked.
    return [re.sub(r"'01[0-9A-Z]{24}'", "'<ulid>'", ln) for ln in _psql(url, FINGERPRINT_SQL).splitlines() if ln]


def _diff(a: list[str], b: list[str], limit: int = 15) -> list[str]:
    sa, sb = set(a), set(b)
    out = ["- " + x for x in sorted(sa - sb)[:limit]] + ["+ " + x for x in sorted(sb - sa)[:limit]]
    return out


def seed_sql(url: str, custom_tables: list[str]) -> tuple[list[str], list[str]]:
    """Insert one row in every given table from information_schema. Returns (seeded, skipped)."""
    seeded, skipped = [], []
    for t in custom_tables:
        cols = _psql(
            url,
            "select column_name, data_type, column_default is not null, is_nullable "
            "from information_schema.columns where table_schema='public' and table_name='%s' "
            "order by ordinal_position" % t,
        ).splitlines()
        checks = _psql(
            url,
            "select pg_get_constraintdef(oid) from pg_constraint "
            "where conrelid='public.\"%s\"'::regclass and contype='c'" % t,
        ).splitlines()
        names, vals = [], []
        for ln in cols:
            col, dtype, has_default, nullable = ln.split("|")
            if nullable == "YES" or has_default == "t":
                continue
            lit = None
            for c in checks:
                if '"%s"' % col in c or "(%s)" % col in c or "(%s " % col in c:
                    m = re.search(r"'([^']+)'::text", c)
                    if m:
                        lit = "'%s'" % m.group(1)
                        break
            if lit is None:
                lit = {
                    "text": "'seed-%s-%s'" % (t, col),
                    "character varying": "'seed'",
                    "integer": "1",
                    "bigint": "1",
                    "numeric": "1",
                    "boolean": "false",
                    "jsonb": "'{}'::jsonb",
                    "json": "'{}'::json",
                }.get(dtype, "now()" if dtype.startswith("timestamp") else None)
            if lit is None:
                lit = "default"
            names.append('"%s"' % col)
            vals.append(lit)
        sql = 'insert into "%s" (%s) values (%s)' % (t, ", ".join(names), ", ".join(vals))
        res = _run(["psql", url, "-X", "-q", "-c", sql], check=False)
        (seeded if res.returncode == 0 else skipped).append(t if res.returncode == 0 else "%s (%s)" % (t, res.stderr.strip().splitlines()[-1] if res.stderr.strip() else "?"))
    return seeded, skipped


class Checker:
    def __init__(self, root: str, base_ref: str, admin_url: str, keep: bool = False):
        self.root, self.base_ref, self.admin_url, self.keep = root, base_ref, admin_url, keep
        self.backend = os.path.join(root, BACKEND_REL)
        self.failures: list[str] = []
        self.notes: list[str] = []
        self.dbs: list[str] = []
        self.suffix = str(os.getpid())

    def url(self, db: str) -> str:
        p = urlsplit(self.admin_url)
        return urlunsplit((p.scheme, p.netloc, "/" + db, "", ""))

    def new_db(self, tag: str) -> str:
        name = "mig_check_%s_%s" % (tag, self.suffix)
        _psql(self.admin_url, 'drop database if exists "%s"' % name)
        _psql(self.admin_url, 'create database "%s"' % name)
        self.dbs.append(name)
        return self.url(name)

    def medusa(self, args: list[str], url: str, check=True):
        env = dict(os.environ, DATABASE_URL=url, MEDUSA_DISABLE_TELEMETRY="true", NODE_ENV="test")
        return _run([os.path.join(self.backend, "node_modules", ".bin", "medusa")] + args, env=env, cwd=self.backend, check=check)

    @contextlib.contextmanager
    def hidden(self, rels: list[str]):
        """Move migration files out of the tree for a while (always restored)."""
        tmp = tempfile.mkdtemp(prefix="mig-hide-")
        moved = []
        try:
            for i, rel in enumerate(rels):
                src = os.path.join(self.root, rel)
                dst = os.path.join(tmp, "%d.ts" % i)
                shutil.move(src, dst)
                moved.append((src, dst))
            yield
        finally:
            for src, dst in moved:
                shutil.move(dst, src)
            shutil.rmtree(tmp, ignore_errors=True)

    def fail(self, msg: str):
        self.failures.append(msg)
        print("FAIL:", msg)

    def tables_of(self, url: str, names: list[str]) -> list[str]:
        return [x for x in _psql(url, "select table_name from information_schema.tables where table_schema='public'").splitlines() if x]

    def run(self) -> int:
        files = migration_files(self.root)
        all_rels = [r for _, _, r in files]
        modmap = module_names(self.root)
        modules = list(modmap.values())
        stamps = [ts for _, ts, _ in files]
        try:
            # core-only baseline: every custom migration hidden
            with self.hidden(all_rels):
                core_url = self.new_db("core")
                self.medusa(["db:migrate"], core_url)
                core_fp = fingerprint(core_url)
                core_tables = set(self.tables_of(core_url, []))
            print("core schema: %d fingerprint lines" % len(core_fp))

            # 1. fresh
            fresh_url = self.new_db("fresh")
            self.medusa(["db:migrate"], fresh_url)
            recorded = set(_psql(fresh_url, "select name from mikro_orm_migrations").splitlines())
            missing = ["Migration" + ts for ts in stamps if "Migration" + ts not in recorded]
            if missing:
                self.fail("fresh migrate: not recorded as applied: " + ", ".join(missing))
            full_fp = fingerprint(fresh_url)
            custom_tables = sorted(set(self.tables_of(fresh_url, [])) - core_tables)
            print("1 fresh: ok (%d migrations, %d custom tables)" % (len(stamps), len(custom_tables)))

            # 2. snapshots: db:generate must not create or change anything
            before = _snapshot_state(self.root)
            res = self.medusa(["db:generate"] + modules, fresh_url, check=False)
            after = _snapshot_state(self.root)
            for path in sorted(set(before) | set(after)):
                if before.get(path) != after.get(path):
                    self.fail("snapshot drift: db:generate changed or created %s" % path)
            _restore_state(self.root, before, after)
            if res.returncode != 0:
                self.fail("db:generate exited %s: %s" % (res.returncode, (res.stdout + res.stderr)[-500:]))
            print("2 snapshots: checked")

            # 3. down: roll everything back, compare with core, migrate again, compare with fresh
            # db:rollback reverts one migration per call, so repeat per module
            for mod, name in modmap.items():
                mine = ["Migration" + ts for m, ts, _ in files if m == mod]
                for _ in range(len(mine)):
                    self.medusa(["db:rollback", name], fresh_url)
            left = [ts for ts in stamps if "Migration" + ts in set(_psql(fresh_url, "select name from mikro_orm_migrations").splitlines())]
            if left:
                self.fail("rollback: still recorded as applied: " + ", ".join(left))
            rolled = fingerprint(fresh_url)
            if rolled != core_fp:
                self.fail("rollback of every custom module does not return to the core schema:\n  " + "\n  ".join(_diff(core_fp, rolled)))
            self.medusa(["db:migrate"], fresh_url)
            again = fingerprint(fresh_url)
            if again != full_fp:
                self.fail("down then up gives a different schema:\n  " + "\n  ".join(_diff(full_fp, again)))
            print("3 down/up: checked")

            # 4. upgrade with seeded data
            base_files = _base_migrations(self.root, self.base_ref)
            if base_files is None:
                self.notes.append("upgrade test skipped: cannot read %s" % self.base_ref)
            else:
                new_rels = [r for r in all_rels if r not in base_files]
                if not new_rels:
                    self.notes.append("upgrade test: no migration differs from %s" % self.base_ref)
                else:
                    up_url = self.new_db("upgrade")
                    with self.hidden(new_rels):
                        self.medusa(["db:migrate"], up_url)
                    base_tables = sorted(set(self.tables_of(up_url, [])) - core_tables)
                    seeded, skipped = seed_sql(up_url, base_tables)
                    if skipped:
                        self.notes.append("not seeded: " + "; ".join(skipped))
                    counts = {t: int(_psql(up_url, 'select count(*) from "%s"' % t)) for t in seeded}
                    ids = {t: _psql(up_url, 'select id::text from "%s" order by 1' % t) for t in seeded}
                    self.medusa(["db:migrate"], up_url)
                    for t in seeded:
                        n = int(_psql(up_url, 'select count(*) from "%s"' % t))
                        if n != counts[t]:
                            self.fail("upgrade: table %s had %d rows, has %d" % (t, counts[t], n))
                        elif _psql(up_url, 'select id::text from "%s" order by 1' % t) != ids[t]:
                            self.fail("upgrade: table %s ids changed" % t)
                    if fingerprint(up_url) != full_fp:
                        self.fail("upgrade path ends in a different schema than a fresh migrate:\n  " + "\n  ".join(_diff(full_fp, fingerprint(up_url))))
                    print("4 upgrade from %s: %d new migrations over %d seeded tables" % (self.base_ref, len(new_rels), len(seeded)))
        finally:
            if not self.keep:
                for db in self.dbs:
                    with contextlib.suppress(Exception):
                        _psql(self.admin_url, 'drop database if exists "%s"' % db)
        for n in self.notes:
            print("NOTE:", n)
        print("RESULT:", "FAIL (%d)" % len(self.failures) if self.failures else "OK")
        return 1 if self.failures else 0


def _snapshot_state(root: str) -> dict[str, str | None]:
    """Content of every migration file and snapshot under the modules, keyed by path."""
    out: dict[str, str | None] = {}
    base = os.path.join(root, MODULES_REL)
    for mod in os.listdir(base):
        mdir = os.path.join(base, mod, "migrations")
        if os.path.isdir(mdir):
            for n in os.listdir(mdir):
                p = os.path.join(mdir, n)
                with open(p, encoding="utf-8") as fh:
                    out[p] = fh.read()
    return out


def _restore_state(root: str, before: dict, after: dict) -> None:
    for p in after:
        if p not in before:
            os.remove(p)
    for p, content in before.items():
        if after.get(p) != content:
            with open(p, "w", encoding="utf-8") as fh:
                fh.write(content)


def _base_migrations(root: str, ref: str) -> set[str] | None:
    res = _run(["git", "-C", root, "ls-tree", "-r", "--name-only", ref, "--", MODULES_REL], check=False)
    if res.returncode != 0:
        return None
    return {ln for ln in res.stdout.splitlines() if re.search(r"/migrations/Migration\d{14}\.ts$", ln)}


# ---------------------------------------------------------------- safety ----

GUARD = "migration-safety:"
DESTRUCTIVE = [
    ("drop table", re.compile(r"\bdrop\s+table\b", re.I)),
    ("drop column", re.compile(r"\bdrop\s+column\b", re.I)),
    ("drop schema", re.compile(r"\bdrop\s+schema\b", re.I)),
    # a TRUNCATE statement, not a "before truncate" trigger or a *_no_truncate name
    ("truncate", re.compile(r"(?<![\w\"])(?<!before )(?<!after )truncate\s+(?:table\s+)?(?:only\s+)?\"?\w", re.I)),
    ("delete from", re.compile(r"\bdelete\s+from\b", re.I)),
    ("alter column type", re.compile(r"\balter\s+column\s+\"?\w+\"?\s+(set\s+data\s+)?type\b", re.I)),
    ("rename", re.compile(r"\brename\s+(to|column)\b", re.I)),
]
CREATE_TABLE_RE = re.compile(r"create\s+table\s+(?:if\s+not\s+exists\s+)?\"?(\w+)\"?", re.I)
CREATE_INDEX_RE = re.compile(
    r"create\s+(?:unique\s+)?index\s+(concurrently\s+)?(?:if\s+not\s+exists\s+)?\"?\w+\"?\s+on\s+(?:only\s+)?\"?(\w+)\"?",
    re.I,
)
ALTER_TABLE_RE = re.compile(r"alter\s+table\s+(?:if\s+exists\s+)?(?:only\s+)?\"?(\w+)\"?", re.I)


def up_body(src: str) -> tuple[str, int]:
    """Text of up() and the 1-based line where it starts ('' when absent)."""
    m = re.search(r"\basync\s+up\s*\(", src)
    if not m:
        return "", 0
    end = re.search(r"\basync\s+down\s*\(", src[m.end():])
    body = src[m.start(): m.end() + end.start()] if end else src[m.start():]
    return body, src[: m.start()].count("\n") + 1


def safety_findings(root: str = ROOT) -> tuple[list[str], list[str]]:
    """(problems, warnings) for the migrations' up() bodies."""
    problems: list[str] = []
    warnings: list[str] = []
    for _mod, _ts, rel in migration_files(root):
        with open(os.path.join(root, rel), encoding="utf-8") as fh:
            src = fh.read()
        body, first = up_body(src)
        lines = body.split("\n")
        created = {t.lower() for t in CREATE_TABLE_RE.findall(body)}
        for i, line in enumerate(lines):
            where = "%s:%d" % (rel, first + i)
            code = line.split("//", 1)[0]
            guarded = any(GUARD in prev for prev in lines[max(0, i - 5): i + 1])
            for name, rx in DESTRUCTIVE:
                if rx.search(code) and not guarded:
                    problems.append("%s: destructive '%s' in up() without a '// %s' guard comment" % (where, name, GUARD))
            for conc, table in CREATE_INDEX_RE.findall(code):
                if not conc and table.lower() not in created and not guarded:
                    warnings.append("%s: CREATE INDEX on existing table %s without CONCURRENTLY (locks writes)" % (where, table))
            at = ALTER_TABLE_RE.search(code)
            if at and at.group(1).lower() not in created and not guarded:
                low = code.lower()
                if re.search(r"add\s+column", low) and "not null" in low and "default" not in low:
                    warnings.append("%s: ADD COLUMN NOT NULL without DEFAULT on existing table %s (fails on rows, rewrites)" % (where, at.group(1)))
                if re.search(r"set\s+not\s+null", low):
                    warnings.append("%s: SET NOT NULL on existing table %s (full scan under lock)" % (where, at.group(1)))
                if re.search(r"add\s+constraint", low) and re.search(r"foreign\s+key|check\s*\(", low) and "not valid" not in low:
                    warnings.append("%s: ADD CONSTRAINT without NOT VALID on existing table %s (validates under lock)" % (where, at.group(1)))
    return problems, warnings


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--db", action="store_true", help="also run the database checks")
    ap.add_argument("--base-ref", default="origin/main", help="git ref holding the previous release (upgrade test)")
    ap.add_argument("--keep-dbs", action="store_true")
    args = ap.parse_args(argv)
    problems = static_problems()
    unsafe, warnings = safety_findings()
    problems += unsafe
    for p in problems:
        print("FAIL:", p)
    for w in warnings:
        print("WARN:", w)
    print("safety: %s, %d warning(s)" % ("FAIL" if unsafe else "ok", len(warnings)))
    print("static: %s (%d migration files)" % ("FAIL" if problems else "ok", len(migration_files())))
    rc = 1 if problems else 0
    if args.db:
        admin = os.environ.get("ADMIN_DATABASE_URL") or "postgres://postgres:%s@localhost:5432/postgres" % os.environ.get("DB_PASSWORD", "postgres")
        rc |= Checker(ROOT, args.base_ref, admin, args.keep_dbs).run()
    return rc


if __name__ == "__main__":
    sys.exit(main())
