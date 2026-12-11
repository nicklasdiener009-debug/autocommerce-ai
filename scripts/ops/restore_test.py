#!/usr/bin/env python3
"""Controlled Postgres backup and restore test (AG-015-03a).

Proves that a pg_dump of an AutoCommerce database restores to an identical
database: same tables, same row counts, same per-table content checksums,
same sequences, indexes, constraints and triggers, and the append-only
triggers of the ledger tables still refuse a DELETE after the restore.

Sandbox only. ``drill`` drops and recreates the database it is given, so it
refuses any database whose name does not start with ``ac_restore_`` and any
host that is not local. It never takes a connection URL. Connection details
come from the standard libpq variables (PGHOST, PGPORT, PGUSER, PGPASSWORD).

Commands:
  fingerprint --db NAME [--out FILE]   print or write a JSON fingerprint
  compare A.json B.json                exit 1 if the fingerprints differ
  drill --db NAME [--seed-sql FILE] [--report FILE]
        optional seed, fingerprint, pg_dump -Fc, dropdb, createdb,
        pg_restore --exit-on-error, fingerprint again, compare, probe the
        append-only triggers. Exit 0 only if every step passed.

Python 3.11+ standard library only; needs psql, pg_dump, pg_restore,
createdb and dropdb on PATH.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import subprocess
import sys
import tempfile
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable, Sequence

SANDBOX_DB = re.compile(r"^ac_restore_[a-z0-9_]{1,40}$")
LOCAL_HOSTS = {"", "localhost", "127.0.0.1", "::1"}
APPEND_ONLY_SUFFIXES = ("_insert_only", "_append_only")
FIELD_SEP = "\x1f"

# Fixed session settings so row text (timestamps, floats) is rendered the
# same way before and after the restore.
PG_SESSION_OPTIONS = "-c TimeZone=UTC -c extra_float_digits=1 -c DateStyle=ISO,YMD"


class DrillError(Exception):
    """A step failed; the message names the step."""


Runner = Callable[[Sequence[str]], "subprocess.CompletedProcess[str]"]


def default_runner(cmd: Sequence[str]) -> "subprocess.CompletedProcess[str]":
    env = dict(os.environ)
    env["PGOPTIONS"] = PG_SESSION_OPTIONS
    return subprocess.run(list(cmd), capture_output=True, text=True, env=env, check=False)


# ---------------------------------------------------------------- guards


def check_sandbox(db: str, host: str | None) -> None:
    """Refuse anything that is not a local throwaway database."""
    if not SANDBOX_DB.match(db or ""):
        raise DrillError(
            f"refusing database {db!r}: drill only touches databases named ac_restore_<name>"
        )
    h = (host or "").strip()
    if h.startswith("/"):
        return  # Unix socket directory: local by definition
    if h not in LOCAL_HOSTS:
        raise DrillError(f"refusing host {h!r}: drill only runs against a local Postgres")


def quote_ident(name: str) -> str:
    return '"' + name.replace('"', '""') + '"'


# ---------------------------------------------------------------- fingerprint

TABLES_SQL = (
    "select table_name from information_schema.tables "
    "where table_schema = 'public' and table_type = 'BASE TABLE' order by table_name"
)
SEQUENCES_SQL = (
    "select sequencename, coalesce(last_value::text, 'null') from pg_sequences "
    "where schemaname = 'public' order by sequencename"
)
INDEXES_SQL = (
    "select tablename || '.' || indexname, indexdef from pg_indexes "
    "where schemaname = 'public' order by 1"
)
CONSTRAINTS_SQL = (
    "select c.conrelid::regclass::text || '.' || c.conname, pg_get_constraintdef(c.oid) "
    "from pg_constraint c join pg_namespace n on n.oid = c.connamespace "
    "where n.nspname = 'public' order by 1"
)
TRIGGERS_SQL = (
    "select t.tgrelid::regclass::text || '.' || t.tgname, t.tgenabled::text "
    "from pg_trigger t join pg_class c on c.oid = t.tgrelid "
    "join pg_namespace n on n.oid = c.relnamespace "
    "where n.nspname = 'public' and not t.tgisinternal order by 1"
)


def checksum_sql(tables: Sequence[str]) -> str:
    """One query: name, row count and an order-independent content checksum per table."""
    parts = []
    for t in tables:
        lit = "'" + t.replace("'", "''") + "'"
        parts.append(
            f"select {lit}, count(*)::text, "
            f"md5(coalesce(string_agg(h, '' order by h), '')) "
            f"from (select md5(r::text) as h from {quote_ident(t)} r) s"
        )
    return "\nunion all\n".join(parts)


def psql(run: Runner, db: str, sql: str) -> list[list[str]]:
    res = run(
        ["psql", "-X", "-At", "-v", "ON_ERROR_STOP=1", "-F", FIELD_SEP, "-d", db, "-c", sql]
    )
    if res.returncode != 0:
        raise DrillError(f"psql on {db} failed: {res.stderr.strip()[:400]}")
    return parse_rows(res.stdout)


def parse_rows(out: str) -> list[list[str]]:
    return [line.split(FIELD_SEP) for line in out.splitlines() if line != ""]


CAST = re.compile(
    r"::(?:\"[^\"]+\"|character varying|double precision|bit varying"
    r"|time(?:stamp)? with(?:out)? time zone|[a-z_][a-z0-9_]*)(?:\[\])?"
)


def normalize_def(text: str) -> str:
    """Hash of an index or constraint definition, insensitive to deparse style.

    Postgres re-deparses expressions after a dump and restore: it can add or
    drop redundant parentheses and move type casts, e.g.
    ``ARRAY[('done'::character varying)::text]`` comes back as
    ``(ARRAY['done'::character varying])::text[]``. Both mean the same.
    Removing casts, parentheses and whitespace before hashing keeps the check
    strict on names, columns, operators and literals but not on that style.
    """
    t = CAST.sub("", text)
    t = re.sub(r"[()\s]", "", t)
    return hashlib.md5(t.encode()).hexdigest()


def def_pairs(rows: list[list[str]]) -> dict[str, str]:
    return {k: normalize_def(v) for k, v in pairs(rows).items()}


def pairs(rows: list[list[str]]) -> dict[str, str]:
    out: dict[str, str] = {}
    for r in rows:
        if len(r) != 2:
            raise DrillError(f"unexpected psql row shape: {len(r)} fields")
        out[r[0]] = r[1]
    return out


def fingerprint(run: Runner, db: str) -> dict:
    tables = [r[0] for r in psql(run, db, TABLES_SQL)]
    table_info: dict[str, dict] = {}
    if tables:
        for row in psql(run, db, checksum_sql(tables)):
            if len(row) != 3:
                raise DrillError(f"unexpected checksum row shape: {len(row)} fields")
            table_info[row[0]] = {"rows": int(row[1]), "md5": row[2]}
    return {
        "tables": table_info,
        "sequences": pairs(psql(run, db, SEQUENCES_SQL)),
        "indexes": def_pairs(psql(run, db, INDEXES_SQL)),
        "constraints": def_pairs(psql(run, db, CONSTRAINTS_SQL)),
        "triggers": pairs(psql(run, db, TRIGGERS_SQL)),
    }


def summary(fp: dict) -> dict:
    return {
        "tables": len(fp["tables"]),
        "rows": sum(t["rows"] for t in fp["tables"].values()),
        "non_empty_tables": sum(1 for t in fp["tables"].values() if t["rows"] > 0),
        "sequences": len(fp["sequences"]),
        "indexes": len(fp["indexes"]),
        "constraints": len(fp["constraints"]),
        "triggers": len(fp["triggers"]),
        "digest": digest(fp),
    }


def digest(fp: dict) -> str:
    """One hash over the whole fingerprint (stable key order)."""
    return hashlib.sha256(json.dumps(fp, sort_keys=True).encode()).hexdigest()


def compare(before: dict, after: dict) -> list[str]:
    """Human-readable differences; empty list means identical."""
    diffs: list[str] = []
    for section in ("tables", "sequences", "indexes", "constraints", "triggers"):
        a = before.get(section, {})
        b = after.get(section, {})
        for k in sorted(set(a) - set(b)):
            diffs.append(f"{section}: {k} missing after restore")
        for k in sorted(set(b) - set(a)):
            diffs.append(f"{section}: {k} only after restore")
        for k in sorted(set(a) & set(b)):
            if a[k] != b[k]:
                if section == "tables":
                    diffs.append(
                        f"tables: {k} rows {a[k]['rows']} -> {b[k]['rows']}"
                        + ("" if a[k]["md5"] == b[k]["md5"] else " (content checksum differs)")
                    )
                else:
                    diffs.append(f"{section}: {k} differs")
    return diffs


def append_only_tables(fp: dict) -> list[str]:
    out = set()
    for key in fp.get("triggers", {}):
        table, _, trig = key.partition(".")
        if trig.endswith(APPEND_ONLY_SUFFIXES):
            out.add(table.strip('"'))
    return sorted(out)


def probe_append_only(run: Runner, db: str, fp: dict) -> list[dict]:
    """A DELETE inside a rolled-back transaction must fail on every append-only table."""
    results = []
    for t in append_only_tables(fp):
        rows = fp["tables"].get(t, {}).get("rows", 0)
        if rows == 0:
            # Row-level triggers do not fire on zero rows; nothing to prove.
            results.append({"table": t, "result": "skipped_empty"})
            continue
        sql = f"begin; delete from {quote_ident(t)}; rollback;"
        res = run(["psql", "-X", "-At", "-v", "ON_ERROR_STOP=1", "-d", db, "-c", sql])
        results.append({"table": t, "result": "blocked" if res.returncode != 0 else "NOT_BLOCKED"})
    return results


# ---------------------------------------------------------------- drill


@dataclass
class Step:
    name: str
    ok: bool
    seconds: float
    detail: str = ""


@dataclass
class DrillReport:
    db: str
    started_at: str = ""
    steps: list[Step] = field(default_factory=list)
    before: dict | None = None
    after: dict | None = None
    dump_bytes: int = 0
    dump_sha256: str = ""
    dump_entries: int = 0
    diffs: list[str] = field(default_factory=list)
    probes: list[dict] = field(default_factory=list)
    ok: bool = False

    def to_json(self) -> dict:
        return {
            "db": self.db,
            "started_at": self.started_at,
            "ok": self.ok,
            "steps": [s.__dict__ for s in self.steps],
            "before": self.before,
            "after": self.after,
            "dump": {
                "bytes": self.dump_bytes,
                "sha256": self.dump_sha256,
                "toc_entries": self.dump_entries,
            },
            "diffs": self.diffs,
            "append_only_probes": self.probes,
        }


def _step(report: DrillReport, name: str, fn: Callable[[], str]) -> None:
    t0 = time.monotonic()
    try:
        detail = fn() or ""
    except DrillError as e:
        report.steps.append(Step(name, False, round(time.monotonic() - t0, 2), str(e)))
        raise
    report.steps.append(Step(name, True, round(time.monotonic() - t0, 2), detail))


def _must(run: Runner, cmd: Sequence[str], what: str) -> "subprocess.CompletedProcess[str]":
    res = run(cmd)
    if res.returncode != 0:
        raise DrillError(f"{what} exited {res.returncode}: {res.stderr.strip()[:400]}")
    return res


def drill(
    db: str,
    host: str | None,
    seed_sql: Path | None,
    workdir: Path,
    run: Runner = default_runner,
) -> DrillReport:
    report = DrillReport(db=db, started_at=time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()))
    dump = workdir / f"{db}.dump"
    try:
        _step(report, "sandbox_guard", lambda: check_sandbox(db, host) or "local ac_restore_ database")
        if seed_sql is not None:
            _step(
                report,
                "seed_synthetic",
                lambda: _must(
                    run,
                    ["psql", "-X", "-q", "-v", "ON_ERROR_STOP=1", "-d", db, "-f", str(seed_sql)],
                    "psql seed",
                )
                and seed_sql.name,
            )

        def before() -> str:
            report.before = fingerprint(run, db)
            s = summary(report.before)
            return f"tables={s['tables']} rows={s['rows']}"

        _step(report, "fingerprint_before", before)

        def do_dump() -> str:
            _must(run, ["pg_dump", "-Fc", "--no-owner", "-d", db, "-f", str(dump)], "pg_dump")
            if not dump.exists() or dump.stat().st_size == 0:
                raise DrillError("pg_dump produced no file")
            report.dump_bytes = dump.stat().st_size
            report.dump_sha256 = hashlib.sha256(dump.read_bytes()).hexdigest()
            toc = _must(run, ["pg_restore", "--list", str(dump)], "pg_restore --list")
            report.dump_entries = sum(
                1 for line in toc.stdout.splitlines() if line and not line.startswith(";")
            )
            return f"bytes={report.dump_bytes} toc_entries={report.dump_entries}"

        _step(report, "pg_dump", do_dump)
        _step(report, "dropdb", lambda: _must(run, ["dropdb", db], "dropdb") and "dropped")

        def gone() -> str:
            res = run(["psql", "-X", "-At", "-d", db, "-c", "select 1"])
            if res.returncode == 0:
                raise DrillError("database still reachable after dropdb")
            return "connection refused as expected"

        _step(report, "confirm_dropped", gone)
        _step(report, "createdb", lambda: _must(run, ["createdb", db], "createdb") and "created empty")
        _step(
            report,
            "pg_restore",
            lambda: _must(
                run,
                ["pg_restore", "--no-owner", "--exit-on-error", "-d", db, str(dump)],
                "pg_restore",
            )
            and "exit 0",
        )

        def after() -> str:
            report.after = fingerprint(run, db)
            s = summary(report.after)
            return f"tables={s['tables']} rows={s['rows']}"

        _step(report, "fingerprint_after", after)

        def cmp() -> str:
            assert report.before is not None and report.after is not None
            report.diffs = compare(report.before, report.after)
            if report.diffs:
                raise DrillError(f"{len(report.diffs)} differences: " + "; ".join(report.diffs[:5]))
            return "identical (digest " + summary(report.after)["digest"][:16] + ")"

        _step(report, "compare", cmp)

        def probes() -> str:
            assert report.after is not None
            report.probes = probe_append_only(run, db, report.after)
            bad = [p["table"] for p in report.probes if p["result"] == "NOT_BLOCKED"]
            if bad:
                raise DrillError("append-only trigger missing after restore on " + ", ".join(bad))
            return ", ".join(f"{p['table']}={p['result']}" for p in report.probes) or "none"

        _step(report, "append_only_probe", probes)
        report.ok = True
    except DrillError:
        report.ok = False
    finally:
        if dump.exists():
            dump.unlink()
    return report


def render(report: DrillReport) -> str:
    lines = [f"restore drill db={report.db} started={report.started_at}"]
    for s in report.steps:
        lines.append(f"  [{'ok' if s.ok else 'FAIL'}] {s.name} ({s.seconds}s) {s.detail}")
    if report.before:
        b = summary(report.before)
        lines.append(
            "  before: tables={tables} non_empty={non_empty_tables} rows={rows} sequences={sequences} "
            "indexes={indexes} constraints={constraints} triggers={triggers} digest={d}".format(
                d=b["digest"][:16], **b
            )
        )
    if report.after:
        a = summary(report.after)
        lines.append(
            "  after:  tables={tables} non_empty={non_empty_tables} rows={rows} sequences={sequences} "
            "indexes={indexes} constraints={constraints} triggers={triggers} digest={d}".format(
                d=a["digest"][:16], **a
            )
        )
    lines.append("RESTORE DRILL " + ("OK" if report.ok else "FAILED"))
    return "\n".join(lines)


# ---------------------------------------------------------------- CLI


def main(argv: Sequence[str] | None = None, run: Runner = default_runner) -> int:
    p = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    sub = p.add_subparsers(dest="cmd", required=True)
    f = sub.add_parser("fingerprint")
    f.add_argument("--db", required=True)
    f.add_argument("--out")
    c = sub.add_parser("compare")
    c.add_argument("a")
    c.add_argument("b")
    d = sub.add_parser("drill")
    d.add_argument("--db", required=True)
    d.add_argument("--seed-sql")
    d.add_argument("--report")
    args = p.parse_args(argv)

    try:
        if args.cmd == "fingerprint":
            fp = fingerprint(run, args.db)
            text = json.dumps(fp, sort_keys=True, indent=1)
            if args.out:
                Path(args.out).write_text(text, encoding="utf-8")
            else:
                print(text)
            print(json.dumps(summary(fp)), file=sys.stderr)
            return 0
        if args.cmd == "compare":
            a = json.loads(Path(args.a).read_text(encoding="utf-8"))
            b = json.loads(Path(args.b).read_text(encoding="utf-8"))
            diffs = compare(a, b)
            for line in diffs:
                print(line)
            print("identical" if not diffs else f"{len(diffs)} differences")
            return 0 if not diffs else 1
    except DrillError as e:
        print(f"error: {e}", file=sys.stderr)
        return 2

    old = os.umask(0o077)
    try:
        with tempfile.TemporaryDirectory(prefix="ac-restore-") as tmp:
            report = drill(
                args.db,
                os.environ.get("PGHOST"),
                Path(args.seed_sql) if args.seed_sql else None,
                Path(tmp),
                run,
            )
    finally:
        os.umask(old)
    print(render(report))
    if args.report:
        Path(args.report).write_text(json.dumps(report.to_json(), indent=1), encoding="utf-8")
    return 0 if report.ok else 1


if __name__ == "__main__":
    sys.exit(main())
