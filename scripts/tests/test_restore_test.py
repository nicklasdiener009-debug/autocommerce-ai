"""Unit tests for scripts/ops/restore_test.py (no database needed: psql and
the pg_* tools are replaced by a fake runner)."""

import contextlib
import io
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "ops"))

import restore_test as rt  # noqa: E402


def proc(code=0, out="", err=""):
    return subprocess.CompletedProcess([], code, stdout=out, stderr=err)


S = rt.FIELD_SEP


class FakePg:
    """Simulates one database for psql, pg_dump, pg_restore, dropdb and createdb."""

    def __init__(self, tables=None, triggers=None):
        self.tables = tables if tables is not None else {"product": (8, "aaa"), "financial_entry": (3, "bbb")}
        self.triggers = triggers if triggers is not None else {
            "financial_entry.financial_entry_insert_only": "O",
            "financial_entry.financial_entry_no_truncate": "O",
        }
        self.exists = True
        self.calls = []
        self.fail = {}  # tool name -> CompletedProcess
        self.after_restore_tables = None
        self.after_restore_triggers = None
        self.delete_blocked = True
        self.restore_fails = False
        self.server_addr = "127.0.0.1"
        self.ledger_out = f"EUR{S}confirmed{S}3{S}1500\n"
        self.after_restore_ledger = None
        self.pauses_out = '["supplier_orders",null]\n'
        self.reactivate_out = "BEGIN\nINSERT 0 1\nglobal\nROLLBACK\n"
        self.probe_stderr = "ERROR:  finance_ledger_insert_only: DELETE on financial_entry is not allowed"

    def __call__(self, cmd):
        cmd = list(cmd)
        self.calls.append(cmd)
        tool = cmd[0]
        if tool in self.fail:
            return self.fail[tool]
        if tool == "pg_dump":
            Path(cmd[cmd.index("-f") + 1]).write_bytes(b"PGDMP fake")
            return proc()
        if tool == "pg_restore" and "--list" in cmd:
            return proc(out=";\n; header\n1; 0 0 TABLE DATA x\n2; 0 0 TRIGGER y\n")
        if tool == "pg_restore":
            if self.restore_fails:
                return proc(1, err="error: could not execute query")
            self.exists = True
            if self.after_restore_ledger is not None:
                self.ledger_out = self.after_restore_ledger
            if self.after_restore_tables is not None:
                self.tables = self.after_restore_tables
            if self.after_restore_triggers is not None:
                self.triggers = self.after_restore_triggers
            return proc()
        if tool == "dropdb":
            self.exists = False
            return proc()
        if tool == "createdb":
            self.exists = True
            self.tables, self._saved = {}, self.tables
            self.triggers, self._saved_t = {}, self.triggers
            return proc()
        if tool == "psql":
            if not self.exists:
                return proc(2, err="database does not exist")
            if "-f" in cmd:
                return proc()
            sql = cmd[cmd.index("-c") + 1]
            if sql.startswith("begin; delete") or sql.startswith("begin; truncate"):
                return proc(3, err=self.probe_stderr) if self.delete_blocked else proc(0)
            if sql == rt.ACTIVE_PAUSES_SQL:
                return proc(out=self.pauses_out)
            if sql == rt.LEDGER_BALANCE_SQL:
                return proc(out=self.ledger_out)
            if sql == rt.PAUSE_REACTIVATE_SQL:
                return proc(out=self.reactivate_out)
            if sql == rt.SERVER_ADDR_SQL:
                return proc(out=f"{self.server_addr}\n")
            if sql == "select 1":
                return proc(out="1\n")
            if sql == rt.TABLES_SQL:
                return proc(out="".join(f"{t}\n" for t in sorted(self.tables)))
            if "union all" in sql or sql.startswith("select '"):
                return proc(out="".join(f"{t}{S}{n}{S}{h}\n" for t, (n, h) in sorted(self.tables.items())))
            if sql == rt.SEQUENCES_SQL:
                return proc(out=f"seq_a{S}5\n")
            if sql == rt.INDEXES_SQL:
                return proc(out=f"product.pk{S}CREATE UNIQUE INDEX pk ON public.product USING btree (id)\n")
            if sql == rt.CONSTRAINTS_SQL:
                return proc(out=f"product.ck{S}CHECK (((a >= 1) AND (a <= 8)))\n")
            if sql == rt.TRIGGERS_SQL:
                return proc(out="".join(f"{k}{S}{v}\n" for k, v in sorted(self.triggers.items())))
        return proc(99, err=f"unexpected {cmd}")


def restore_same(fake):
    """After createdb wiped state, pg_restore brings the original back."""
    orig_tables, orig_triggers = dict(fake.tables), dict(fake.triggers)
    fake.after_restore_tables = orig_tables
    fake.after_restore_triggers = orig_triggers


class PauseAndWordingTests(unittest.TestCase):
    def test_pause_state_step_and_privacy_wording(self):
        fake = FakePg()
        restore_same(fake)
        fake.probe_stderr = "ERROR:  privacy_request_event is append-only"
        with tempfile.TemporaryDirectory() as d:
            report = rt.drill("ac_restore_x", {}, None, Path(d), fake)
        self.assertTrue(report.ok, [s.__dict__ for s in report.steps])
        self.assertEqual(report.steps[-1].name, "pause_state")

    def test_reactivation_not_effective_fails(self):
        fake = FakePg()
        restore_same(fake)
        fake.reactivate_out = "BEGIN\nINSERT 0 1\nROLLBACK\n"
        with tempfile.TemporaryDirectory() as d:
            report = rt.drill("ac_restore_x", {}, None, Path(d), fake)
        self.assertFalse(report.ok)
        self.assertEqual(report.steps[-1].name, "pause_state")

    def test_no_change_suffix_counts_as_append_only(self):
        fp = {"triggers": {"privacy_request_event.privacy_request_event_no_change": "O"}}
        self.assertEqual(rt.append_only_tables(fp), ["privacy_request_event"])


class GuardTests(unittest.TestCase):
    def test_accepts_sandbox_names_and_local_hosts(self):
        for env in ({}, {"PGHOST": ""}, {"PGHOST": "localhost"}, {"PGHOST": "127.0.0.1"},
                    {"PGHOST": "::1"}, {"PGHOST": "/var/run/postgresql"},
                    {"PGHOST": "localhost", "PGHOSTADDR": "127.0.0.1"}, {"PGHOSTADDR": "::1"}):
            rt.check_sandbox("ac_restore_wave1", env)

    def test_refuses_real_database_names(self):
        for db in ("autocommerce", "postgres", "ac_restore_", "AC_RESTORE_X", "ac_restore_x;drop", ""):
            with self.assertRaises(rt.DrillError):
                rt.check_sandbox(db, {"PGHOST": "localhost"})

    def test_refuses_remote_hosts(self):
        for host in ("db.example.com", "10.0.0.5", "postgres", "localhost,db.example.com"):
            with self.assertRaises(rt.DrillError):
                rt.check_sandbox("ac_restore_x", {"PGHOST": host})

    def test_refuses_remote_hostaddr_even_with_local_or_unset_host(self):
        for env in ({"PGHOSTADDR": "192.0.2.1"}, {"PGHOST": "localhost", "PGHOSTADDR": "10.0.0.5"}):
            with self.assertRaisesRegex(rt.DrillError, "PGHOSTADDR"):
                rt.check_sandbox("ac_restore_x", env)

    def test_refuses_service_definitions(self):
        for env in ({"PGSERVICE": "prod"}, {"PGSERVICEFILE": "/tmp/pg_service.conf"},
                    {"PGHOST": "localhost", "PGSERVICE": "x"}):
            with self.assertRaisesRegex(rt.DrillError, "PGSERVICE"):
                rt.check_sandbox("ac_restore_x", env)


class PureTests(unittest.TestCase):
    def test_quote_ident_escapes_quotes(self):
        self.assertEqual(rt.quote_ident('a"b'), '"a""b"')
        self.assertEqual(rt.quote_ident("order"), '"order"')

    def test_checksum_sql_quotes_names(self):
        sql = rt.checksum_sql(["order", "it's"])
        self.assertIn('from "order" r', sql)
        self.assertIn("'it''s'", sql)
        self.assertEqual(sql.count("union all"), 1)

    def test_normalize_def_ignores_redeparse_style(self):
        a = ("CREATE INDEX i ON public.w USING btree (u) WHERE ((state)::text = ANY "
             "(ARRAY[('done'::character varying)::text, ('failed'::character varying)::text]))")
        b = ("CREATE INDEX i ON public.w USING btree (u) WHERE ((state)::text = ANY "
             "((ARRAY['done'::character varying, 'failed'::character varying])::text[]))")
        self.assertEqual(rt.normalize_def(a), rt.normalize_def(b))
        self.assertEqual(
            rt.normalize_def('CHECK ((("to" >= 1) AND ("to" <= 8)))'),
            rt.normalize_def('CHECK (("to" >= 1) AND ("to" <= 8))'),
        )

    def test_normalize_def_keeps_real_differences(self):
        self.assertNotEqual(rt.normalize_def("CHECK ((a >= 1))"), rt.normalize_def("CHECK ((a >= 2))"))
        self.assertNotEqual(rt.normalize_def("btree (a, b)"), rt.normalize_def("btree (b, a)"))
        self.assertNotEqual(rt.normalize_def("x = 'done'"), rt.normalize_def("x = 'failed'"))

    def test_parse_rows_and_pairs(self):
        rows = rt.parse_rows(f"a{S}1\n\nb{S}2\n")
        self.assertEqual(rt.pairs(rows), {"a": "1", "b": "2"})
        with self.assertRaises(rt.DrillError):
            rt.pairs([["only-one"]])

    def test_compare_reports_each_kind_of_difference(self):
        base = {
            "tables": {"a": {"rows": 1, "md5": "x"}, "b": {"rows": 2, "md5": "y"}},
            "sequences": {"s": "5"},
            "indexes": {"i": "h"},
            "constraints": {},
            "triggers": {"t.t_insert_only": "O"},
        }
        self.assertEqual(rt.compare(base, json.loads(json.dumps(base))), [])
        other = json.loads(json.dumps(base))
        other["tables"]["a"] = {"rows": 1, "md5": "z"}
        del other["tables"]["b"]
        other["tables"]["c"] = {"rows": 0, "md5": "e"}
        other["sequences"]["s"] = "4"
        other["triggers"] = {}
        diffs = rt.compare(base, other)
        self.assertIn("tables: b missing after restore", diffs)
        self.assertIn("tables: c only after restore", diffs)
        self.assertIn("tables: a rows 1 -> 1 (content checksum differs)", diffs)
        self.assertIn("sequences: s differs", diffs)
        self.assertIn("triggers: t.t_insert_only missing after restore", diffs)

    def test_append_only_tables_from_trigger_names(self):
        fp = {"triggers": {
            "financial_entry.financial_entry_insert_only": "O",
            "financial_entry.financial_entry_no_truncate": "O",
            "ops_exception_event.ops_exception_event_append_only": "O",
            '"order".order_audit': "O",
        }}
        self.assertEqual(rt.append_only_tables(fp), ["financial_entry", "ops_exception_event"])

    def test_digest_is_stable_and_sensitive(self):
        a = {"tables": {"x": {"rows": 1, "md5": "m"}}, "sequences": {}}
        b = {"sequences": {}, "tables": {"x": {"md5": "m", "rows": 1}}}
        self.assertEqual(rt.digest(a), rt.digest(b))
        b["tables"]["x"]["rows"] = 2
        self.assertNotEqual(rt.digest(a), rt.digest(b))


class DrillTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.work = Path(self._tmp.name)

    def tearDown(self):
        self._tmp.cleanup()

    def names(self, report):
        return [(s.name, s.ok) for s in report.steps]

    def test_happy_path_runs_every_step_in_order_and_cleans_the_dump(self):
        fake = FakePg()
        restore_same(fake)
        report = rt.drill("ac_restore_t", {"PGHOST": "localhost"}, None, self.work, fake)
        self.assertTrue(report.ok, rt.render(report))
        self.assertEqual(
            [n for n, _ in self.names(report)],
            ["sandbox_guard", "server_is_local", "fingerprint_before", "pg_dump", "dropdb", "confirm_dropped",
             "createdb", "pg_restore", "fingerprint_after", "compare", "ledger_balance", "append_only_probe", "pause_state"],
        )
        self.assertEqual(report.dump_entries, 2)
        self.assertEqual(report.probes, [
            {"table": "financial_entry", "op": "delete", "result": "blocked"},
            {"table": "financial_entry", "op": "truncate", "result": "blocked"},
        ])
        self.assertFalse((self.work / "ac_restore_t.dump").exists())
        restore_cmd = [c for c in fake.calls if c[0] == "pg_restore" and "--list" not in c][0]
        self.assertIn("--exit-on-error", restore_cmd)
        self.assertIn("RESTORE DRILL OK", rt.render(report))

    def test_ledger_balance_difference_fails_the_drill(self):
        fake = FakePg()
        restore_same(fake)
        fake.after_restore_ledger = f"EUR{S}confirmed{S}3{S}1499\n"
        report = rt.drill("ac_restore_t", {"PGHOST": "localhost"}, None, self.work, fake)
        self.assertFalse(report.ok)
        self.assertEqual(self.names(report)[-1], ("ledger_balance", False))

    def test_seed_step_runs_first_when_given(self):
        fake = FakePg()
        restore_same(fake)
        seed = self.work / "seed.sql"
        seed.write_text("select 1;")
        report = rt.drill("ac_restore_t", {}, seed, self.work, fake)
        self.assertTrue(report.ok)
        self.assertEqual(report.steps[2].name, "seed_synthetic")

    def test_guard_failure_touches_nothing(self):
        fake = FakePg()
        report = rt.drill("autocommerce", {"PGHOST": "localhost"}, None, self.work, fake)
        self.assertFalse(report.ok)
        self.assertEqual(fake.calls, [])
        self.assertEqual(self.names(report), [("sandbox_guard", False)])

    def test_pg_restore_failure_fails_the_drill(self):
        fake = FakePg()
        fake.restore_fails = True
        report = rt.drill("ac_restore_t", {"PGHOST": "localhost"}, None, self.work, fake)
        self.assertFalse(report.ok)
        self.assertEqual((report.steps[-1].name, report.steps[-1].ok), ("pg_restore", False))
        self.assertIn("RESTORE DRILL FAILED", rt.render(report))
        self.assertFalse((self.work / "ac_restore_t.dump").exists())

    def test_unreadable_dump_never_drops_the_database(self):
        fake = FakePg()
        fake.fail["pg_restore"] = proc(1, err="input file does not appear to be a valid archive")
        report = rt.drill("ac_restore_t", {"PGHOST": "localhost"}, None, self.work, fake)
        self.assertFalse(report.ok)
        self.assertEqual(report.steps[-1].name, "pg_dump")
        self.assertNotIn("dropdb", [c[0] for c in fake.calls])

    def test_pg_dump_failure_never_drops_the_database(self):
        fake = FakePg()
        fake.fail["pg_dump"] = proc(1, err="permission denied")
        report = rt.drill("ac_restore_t", {"PGHOST": "localhost"}, None, self.work, fake)
        self.assertFalse(report.ok)
        self.assertNotIn("dropdb", [c[0] for c in fake.calls])

    def test_database_still_reachable_after_drop_fails(self):
        fake = FakePg()
        fake.fail["dropdb"] = proc(0)  # pretends success but drops nothing
        report = rt.drill("ac_restore_t", {"PGHOST": "localhost"}, None, self.work, fake)
        self.assertFalse(report.ok)
        self.assertEqual(report.steps[-1].name, "confirm_dropped")

    def test_missing_rows_after_restore_fail_compare(self):
        fake = FakePg()
        restore_same(fake)
        fake.after_restore_tables = {"product": (7, "aaa"), "financial_entry": (3, "bbb")}
        report = rt.drill("ac_restore_t", {"PGHOST": "localhost"}, None, self.work, fake)
        self.assertFalse(report.ok)
        self.assertEqual(report.steps[-1].name, "compare")
        self.assertIn("tables: product rows 8 -> 7", report.diffs)

    def test_trigger_present_but_not_blocking_fails_probe(self):
        fake = FakePg()
        restore_same(fake)
        fake.delete_blocked = False
        report = rt.drill("ac_restore_t", {"PGHOST": "localhost"}, None, self.work, fake)
        self.assertFalse(report.ok)
        self.assertEqual(report.steps[-1].name, "append_only_probe")
        self.assertEqual(report.probes[0]["result"], "NOT_BLOCKED")

    def test_other_errors_do_not_count_as_blocked(self):
        fake = FakePg()
        restore_same(fake)
        fake.probe_stderr = "psql: error: connection to server failed"
        report = rt.drill("ac_restore_t", {"PGHOST": "localhost"}, None, self.work, fake)
        self.assertFalse(report.ok)
        self.assertEqual(report.steps[-1].name, "append_only_probe")
        self.assertEqual({p["result"] for p in report.probes}, {"ERROR"})

    def test_remote_server_address_stops_before_anything_is_dropped(self):
        fake = FakePg()
        fake.server_addr = "192.0.2.1"
        report = rt.drill("ac_restore_t", {}, None, self.work, fake)
        self.assertFalse(report.ok)
        self.assertEqual(report.steps[-1].name, "server_is_local")
        self.assertNotIn("pg_dump", [c[0] for c in fake.calls])
        self.assertNotIn("dropdb", [c[0] for c in fake.calls])

    def test_unix_socket_server_passes(self):
        fake = FakePg()
        fake.server_addr = "unix-socket"
        restore_same(fake)
        self.assertTrue(rt.drill("ac_restore_t", {}, None, self.work, fake).ok)

    def test_empty_append_only_table_is_skipped_not_passed_silently(self):
        fake = FakePg(tables={"financial_entry": (0, "e")})
        restore_same(fake)
        report = rt.drill("ac_restore_t", {"PGHOST": "localhost"}, None, self.work, fake)
        self.assertTrue(report.ok)
        self.assertEqual(report.probes[0], {"table": "financial_entry", "op": "delete", "result": "skipped_empty"})
        # TRUNCATE is a statement trigger and is probed even on an empty table.
        self.assertEqual(report.probes[1], {"table": "financial_entry", "op": "truncate", "result": "blocked"})


class CliTests(unittest.TestCase):
    def run_main(self, argv, runner):
        out, err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            code = rt.main(argv, runner)
        return code, out.getvalue(), err.getvalue()

    def test_fingerprint_and_compare(self):
        with tempfile.TemporaryDirectory() as tmp:
            a, b = Path(tmp, "a.json"), Path(tmp, "b.json")
            fake = FakePg()
            code, _, err = self.run_main(["fingerprint", "--db", "ac_restore_t", "--out", str(a)], fake)
            self.assertEqual(code, 0)
            self.assertIn('"tables": 2', err)
            fake.tables["product"] = (8, "changed")
            self.run_main(["fingerprint", "--db", "ac_restore_t", "--out", str(b)], fake)
            code, out, _ = self.run_main(["compare", str(a), str(a)], fake)
            self.assertEqual((code, out.strip()), (0, "identical"))
            code, out, _ = self.run_main(["compare", str(a), str(b)], fake)
            self.assertEqual(code, 1)
            self.assertIn("content checksum differs", out)

    def test_fingerprint_via_compose_runs_psql_in_the_container(self):
        fake = FakePg()
        orig = fake.__call__

        def strip(cmd):
            cmd = list(cmd)
            if cmd[:2] == ["docker", "compose"]:
                self.assertEqual(cmd[2:7], ["-f", "docker-compose.staging.yml", "exec", "-T", "-e"])
                self.assertTrue(cmd[7].startswith("PGOPTIONS=-c TimeZone=UTC"))
                self.assertEqual(cmd[8:12], ["postgres", "psql", "-U", "autocommerce"])
                cmd = ["psql"] + cmd[12:]
            else:
                self.fail(f"psql not prefixed: {cmd}")
            return orig(cmd)

        code, out, _ = self.run_main(
            ["fingerprint", "--db", "autocommerce", "--compose-file", "docker-compose.staging.yml"], strip)
        self.assertEqual(code, 0)
        self.assertIn('"product"', out)

    def test_psql_error_exits_2(self):
        fake = FakePg()
        fake.fail["psql"] = proc(2, err="connection refused")
        code, _, err = self.run_main(["fingerprint", "--db", "x"], fake)
        self.assertEqual(code, 2)
        self.assertIn("connection refused", err)

    def test_drill_writes_report_and_exit_code(self):
        with tempfile.TemporaryDirectory() as tmp:
            rep = Path(tmp, "r.json")
            fake = FakePg()
            restore_same(fake)
            code, out, _ = self.run_main(["drill", "--db", "ac_restore_t", "--report", str(rep)], fake)
            self.assertEqual(code, 0, out)
            data = json.loads(rep.read_text())
            self.assertTrue(data["ok"])
            self.assertEqual(data["dump"]["toc_entries"], 2)
            code, out, _ = self.run_main(["drill", "--db", "autocommerce"], FakePg())
            self.assertEqual(code, 1)
            self.assertIn("refusing database", out)


if __name__ == "__main__":
    unittest.main()
