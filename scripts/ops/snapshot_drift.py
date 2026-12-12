#!/usr/bin/env python3
"""Snapshot drift check (AG-015-31): would `medusa db:generate` create a migration?

For a model/snapshot/migration set that is in sync, `medusa db:generate <module>`
writes nothing. A stale .snapshot-*.json (a migration added by hand without
refreshing the snapshot) makes the next developer's db:generate emit a surprise
migration. This script migrates a scratch database, runs db:generate once per
custom module, and fails if any migration or snapshot file is created or changed.
The tree is restored afterwards.

    python3 scripts/ops/snapshot_drift.py [--modules a,b] [--keep-db]

Needs `pnpm install`, Postgres (ADMIN_DATABASE_URL, default
postgres://postgres:$DB_PASSWORD@localhost:5432/postgres) and Redis (REDIS_URL).
Creates and drops one database named snap_drift_<pid>. Standard library only.
"""
from __future__ import annotations

import argparse
import contextlib
import os
import subprocess
import sys
from urllib.parse import urlsplit, urlunsplit

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import migration_check as mc  # noqa: E402


def changed_files(root: str) -> dict[str, str | None]:
    """Content of every file under every module's migrations dir (also new dirs)."""
    out: dict[str, str | None] = {}
    base = os.path.join(root, mc.MODULES_REL)
    for mod in os.listdir(base):
        for dirpath, _d, names in os.walk(os.path.join(base, mod, "migrations")):
            for n in names:
                p = os.path.join(dirpath, n)
                with open(p, encoding="utf-8") as fh:
                    out[p] = fh.read()
    return out


def warn_models_without_migrations(root: str) -> None:
    base = os.path.join(root, mc.MODULES_REL)
    for mod in sorted(os.listdir(base)):
        if os.path.isdir(os.path.join(base, mod, "models")) and not os.path.isdir(os.path.join(base, mod, "migrations")):
            print("WARN module %s has models but no migrations dir (not checked by name)" % mod)


def drift(before: dict, after: dict) -> list[str]:
    out = []
    for path in sorted(set(before) | set(after)):
        if path not in before:
            out.append("created " + path)
        elif path not in after:
            out.append("deleted " + path)
        elif before[path] != after[path]:
            out.append("changed " + path)
    return out


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--modules", help="comma separated module names (default: all custom modules)")
    ap.add_argument("--keep-db", action="store_true")
    args = ap.parse_args(argv)

    admin = os.environ.get("ADMIN_DATABASE_URL") or "postgres://postgres:%s@localhost:5432/postgres" % os.environ.get("DB_PASSWORD", "")
    root = mc.ROOT
    backend = os.path.join(root, mc.BACKEND_REL)
    names = sorted(set(mc.module_names(root).values()))
    warn_models_without_migrations(root)
    if args.modules:
        want = set(args.modules.split(","))
        names = [n for n in names if n in want]
    p = urlsplit(admin)
    db = "snap_drift_%d" % os.getpid()
    url = urlunsplit((p.scheme, p.netloc, "/" + db, "", ""))
    env = dict(os.environ, DATABASE_URL=url, MEDUSA_DISABLE_TELEMETRY="true", NODE_ENV="test")
    medusa = os.path.join(backend, "node_modules", ".bin", "medusa")
    failures: list[str] = []
    mc._psql(admin, 'drop database if exists "%s"' % db)
    mc._psql(admin, 'create database "%s"' % db)
    try:
        mc._run([medusa, "db:migrate"], env=env, cwd=backend)
        for name in names:
            before = changed_files(root)
            res = mc._run([medusa, "db:generate", name], env=env, cwd=backend, check=False)
            after = changed_files(root)
            found = drift(before, after)
            mc._restore_state(root, before, after)
            if found:
                failures.append("%s: %s" % (name, "; ".join(found)))
                print("DRIFT %s: %s" % (name, "; ".join(found)))
            elif res.returncode != 0:
                failures.append("%s: db:generate exited %s: %s" % (name, res.returncode, (res.stdout + res.stderr)[-300:]))
                print("ERROR %s" % name)
            else:
                print("ok    %s" % name)
    finally:
        if not args.keep_db:
            with contextlib.suppress(Exception):
                mc._psql(admin, 'drop database if exists "%s"' % db)
    print("RESULT:", "FAIL (%d module(s))" % len(failures) if failures else "OK (%d modules)" % len(names))
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
