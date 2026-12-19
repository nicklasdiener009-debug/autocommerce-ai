#!/usr/bin/env python3
"""Controlled Postgres backup and restore test (AG-015-03a).

Proves that a pg_dump of an AutoCommerce database restores to an identical
database: same tables, same row counts, same per-table content checksums,
same sequences, indexes, constraints and triggers, and the append-only
triggers of the ledger tables still refuse a DELETE after the restore.

Sandbox only. ``drill`` drops and recreates the database it is given, so it
refuses any database whose name does not start with ``ac_restore_``, any
non-local PGHOST or PGHOSTADDR, any PGSERVICE or PGSERVICEFILE, and, before
it drops anything, a server that reports a non-loopback address. It never
takes a connection URL. Connection details come from the standard libpq
variables (PGHOST, PGPORT, PGUSER, PGPASSWORD).

Commands:
  fingerprint --db NAME [--out FILE] [--compose-file F --compose-user U]
        print or write a JSON fingerprint; with --compose-file psql runs inside
        the compose service ``postgres`` (staging: no published port)
  compare A.json B.json                exit 1 if the fingerprints differ
  drill --db NAME [--seed-sql FILE] [--report FILE]
        optional seed, fingerprint, pg_dump -Fc, dropdb, createdb,
        pg_restore --exit-on-error, fingerprint again, compare, probe the
        append-only triggers (DELETE and TRUNCATE must fail with the
        trigger's own error), check the pause state. Exit 0 only if every step passed.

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
from typing import Callable, Mapping, Sequence

SANDBOX_DB = re.compile(r"^ac_restore_[a-z0-9_]{1,40}$")
LOCAL_HOSTS = {"", "localhost", "127.0.0.1", "::1"}
LOOPBACK_ADDRS = {"127.0.0.1", "::1"}
APPEND_ONLY_SUFFIXES = ("_insert_only", "_append_only", "_no_change")
# Trigger functions word their error differently ("... is not allowed" in most
# modules, "... is append-only" in privacy_request_event); both count as blocked.
APPEND_ONLY_ERRORS = ("is not allowed", "is append-only")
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


def check_sandbox(db: str, env: Mapping[str, str]) -> None:
    """Refuse anything that is not a local throwaway database.

    libpq can be pointed elsewhere by PGHOST (also a comma list), PGHOSTADDR
    (wins over PGHOST) and a service definition (PGSERVICE, PGSERVICEFILE or
    ~/.pg_service.conf through PGSERVICE). All are checked; the server's own
    address is checked again before anything is dropped (check_server_local).
    """
    if not SANDBOX_DB.match(db or ""):
        raise DrillError(
            f"refusing database {db!r}: drill only touches databases named ac_restore_<name>"
        )
    for var in ("PGSERVICE", "PGSERVICEFILE"):
        if env.get(var, "").strip():
            raise DrillError(f"refusing {var}: a service definition can point to any host")
    h = env.get("PGHOST", "").strip()
    if "," in h:
        raise DrillError(f"refusing PGHOST {h!r}: multiple hosts")
    if not h.startswith("/") and h not in LOCAL_HOSTS:
        raise DrillError(f"refusing host {h!r}: drill only runs against a local Postgres")
    addr = env.get("PGHOSTADDR", "").strip()
    if addr and addr not in LOOPBACK_ADDRS:
        raise DrillError(f"refusing PGHOSTADDR {addr!r}: drill only runs against a local Postgres")


SERVER_ADDR_SQL = "select coalesce(host(inet_server_addr()), 'unix-socket')"


def check_server_local(run: Runner, db: str) -> str:
    """Ask the server which address it was reached on; only a socket or loopback passes."""
    rows = psql(run, db, SERVER_ADDR_SQL)
    addr = rows[0][0] if rows and rows[0] else ""
    if addr != "unix-socket" and addr not in LOOPBACK_ADDRS and not addr.startswith("127."):
        raise DrillError(f"refusing server address {addr!r}: not a local Postgres")
    return f"server address {addr}"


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


# Optional command prefix for psql, e.g. docker compose exec (fingerprint only).
def compose_prefix(compose_file: str, user: str) -> list[str]:
    """psql inside the compose service ``postgres``; PGOPTIONS passed explicitly."""
    return [
        "docker", "compose", "-f", compose_file, "exec", "-T",
        "-e", f"PGOPTIONS={PG_SESSION_OPTIONS}", "postgres",
    ], ["-U", user]


def psql(run: Runner, db: str, sql: str, prefix: Sequence[str] = (), extra: Sequence[str] = ()) -> list[list[str]]:
    res = run(
        [*prefix, "psql", *extra, "-X", "-At", "-v", "ON_ERROR_STOP=1", "-F", FIELD_SEP, "-d", db, "-c", sql]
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
    strict on names, columns, operators, literals and their order.

    Known limit: because every parenthesis is removed, two definitions that
    differ only in grouping (``(a OR b) AND c`` versus ``a OR (b AND c)``)
    hash the same. A restore cannot regroup an expression, so this cannot
    hide a restore defect, but the check is not a general SQL comparison.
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


def fingerprint(run: Runner, db: str, prefix: Sequence[str] = (), extra: Sequence[str] = ()) -> dict:
    def q(sql: str) -> list[list[str]]:
        return psql(run, db, sql, prefix, extra)

    tables = [r[0] for r in q(TABLES_SQL)]
    table_info: dict[str, dict] = {}
    if tables:
        for row in q(checksum_sql(tables)):
            if len(row) != 3:
                raise DrillError(f"unexpected checksum row shape: {len(row)} fields")
            table_info[row[0]] = {"rows": int(row[1]), "md5": row[2]}
    return {
        "tables": table_info,
        "sequences": pairs(q(SEQUENCES_SQL)),
        "indexes": def_pairs(q(INDEXES_SQL)),
        "constraints": def_pairs(q(CONSTRAINTS_SQL)),
        "triggers": pairs(q(TRIGGERS_SQL)),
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


def no_truncate_tables(fp: dict) -> list[str]:
    return sorted(
        {k.partition(".")[0].strip('"') for k in fp.get("triggers", {}) if k.endswith("_no_truncate")}
    )


def _probe(run: Runner, db: str, sql: str) -> str:
    res = run(["psql", "-X", "-At", "-v", "ON_ERROR_STOP=1", "-d", db, "-c", sql])
    if res.returncode == 0:
        return "NOT_BLOCKED"
    # Only the trigger's own error counts; a connection or syntax error proves nothing.
    return "blocked" if any(e in res.stderr for e in APPEND_ONLY_ERRORS) else "ERROR"


def probe_append_only(run: Runner, db: str, fp: dict) -> list[dict]:
    """DELETE (row trigger) and TRUNCATE (statement trigger) inside a rolled-back
    transaction must fail with the trigger's error on every protected table."""
    results = []
    for t in append_only_tables(fp):
        rows = fp["tables"].get(t, {}).get("rows", 0)
        if rows == 0:
            # Row-level triggers do not fire on zero rows; nothing to prove.
            results.append({"table": t, "op": "delete", "result": "skipped_empty"})
        else:
            sql = f"begin; delete from {quote_ident(t)}; rollback;"
            results.append({"table": t, "op": "delete", "result": _probe(run, db, sql)})
    for t in no_truncate_tables(fp):
        sql = f"begin; truncate {quote_ident(t)}; rollback;"
        results.append({"table": t, "op": "truncate", "result": _probe(run, db, sql)})
    return results


# Active pause = latest pause_switch_event per scope_key has active = true.
ACTIVE_PAUSES_SQL = (
    "select scope_key from (select distinct on (scope_key) scope_key, active from pause_switch_event "
    "order by scope_key, set_at desc, id desc) p where active order by 1"
)
PAUSE_REACTIVATE_SQL = (
    "begin; insert into pause_switch_event (id, scope_key, scope, target, active, reason, set_by_type, set_by, "
    "set_at, created_at, updated_at) values ('pse_drill_reactivate', '[\"global\",null]', 'global', null, true, "
    "'restore drill re-activation', 'system', 'restore-drill', now() + interval '1 day', now(), now()); "
    "select scope from (select distinct on (scope_key) scope, active from pause_switch_event "
    "order by scope_key, set_at desc, id desc) p where active and scope = 'global'; rollback;"
)


LEDGER_BALANCE_SQL = (
    "select currency, status, count(*), coalesce(sum(amount_minor), 0) "
    "from financial_entry group by currency, status order by currency, status"
)


def ledger_balance(run: Runner, db: str) -> list[list[str]]:
    """Per currency and status: entry count and the sum of amount_minor."""
    return psql(run, db, LEDGER_BALANCE_SQL)


def active_pauses(run: Runner, db: str) -> list[str]:
    return [r[0] for r in psql(run, db, ACTIVE_PAUSES_SQL)]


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
    pause_before: list[str] = field(default_factory=list)
    ledger_before: list[list[str]] = field(default_factory=list)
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
            "active_pauses_before": self.pause_before,
            "ledger_balance": self.ledger_before,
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
    env: Mapping[str, str],
    seed_sql: Path | None,
    workdir: Path,
    run: Runner = default_runner,
) -> DrillReport:
    report = DrillReport(db=db, started_at=time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()))
    dump = workdir / f"{db}.dump"
    try:
        _step(report, "sandbox_guard", lambda: check_sandbox(db, env) or "local ac_restore_ database")
        _step(report, "server_is_local", lambda: check_server_local(run, db))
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
        report.pause_before = active_pauses(run, db)
        report.ledger_before = ledger_balance(run, db)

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

        def ledger() -> str:
            after_l = ledger_balance(run, db)
            if after_l != report.ledger_before:
                raise DrillError(f"ledger balance differs: {report.ledger_before} -> {after_l}")
            return "; ".join(f"{c}/{st} n={n} sum={a}" for c, st, n, a in after_l) or "no ledger rows"

        _step(report, "ledger_balance", ledger)

        def probes() -> str:
            assert report.after is not None
            report.probes = probe_append_only(run, db, report.after)
            bad = [f"{p['table']} {p['op']} {p['result']}" for p in report.probes
                   if p["result"] not in ("blocked", "skipped_empty")]
            if bad:
                raise DrillError("append-only protection not proven after restore: " + ", ".join(bad))
            return ", ".join(f"{p['table']}:{p['op']}={p['result']}" for p in report.probes) or "none"

        _step(report, "append_only_probe", probes)

        def pause() -> str:
            assert report.before is not None
            before_p = report.pause_before
            after_p = active_pauses(run, db)
            if before_p != after_p:
                raise DrillError(f"active pauses differ after restore: {before_p} -> {after_p}")
            # A pause set again after the restore (backup-restore.md step 6) must
            # take effect: a new active global event wins over the restored state.
            res = run(["psql", "-X", "-At", "-v", "ON_ERROR_STOP=1", "-d", db, "-c", PAUSE_REACTIVATE_SQL])
            if res.returncode != 0 or res.stdout.strip().splitlines()[-2:-1] != ["global"]:
                raise DrillError(f"pause re-activation not effective after restore: {res.stderr.strip()[:300]}")
            return f"restored active pauses={after_p or 'none'}; re-activated global pause effective (rolled back)"

        _step(report, "pause_state", pause)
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
    f.add_argument("--compose-file", help="run psql via docker compose exec in service postgres")
    f.add_argument("--compose-user", default="autocommerce")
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
            prefix, extra = (
                compose_prefix(args.compose_file, args.compose_user) if args.compose_file else ([], [])
            )
            fp = fingerprint(run, args.db, prefix, extra)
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
                os.environ,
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
