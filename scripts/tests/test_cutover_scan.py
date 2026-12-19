"""Unit tests for scripts/ops/cutover-scan (B166-04). No database needed."""

import importlib.machinery
import importlib.util
import re
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent.parent
_p = str(ROOT / "scripts" / "ops" / "cutover-scan")
_loader = importlib.machinery.SourceFileLoader("cutover_scan", _p)
_spec = importlib.util.spec_from_loader("cutover_scan", _loader)
cs = importlib.util.module_from_spec(_spec)
_loader.exec_module(cs)


class CutoverScanTest(unittest.TestCase):
    def test_all_queries_are_selects(self):
        for c in cs.CHECKS:
            for sql in (c[3], c[4]):
                if sql:
                    self.assertTrue(re.match(r"^\s*select\b", sql, re.I), c[0])
                    self.assertNotRegex(sql, r"(?i)\b(delete|update|insert|drop|alter|truncate)\b", c[0])

    def test_run_sql_rejects_non_select(self):
        with self.assertRaises(ValueError):
            cs.run_sql("postgres://x", "delete from product")

    def test_clean_db_is_ok(self):
        r = cs.scan(lambda sql: ["0"])
        self.assertTrue(all(x["status"] == "OK" for x in r))

    def test_findings_and_levels(self):
        def runner(sql):
            return ["3"] if "system:seed" in sql and sql.startswith("select count") else (
                ["gbli_a"] if sql.startswith("select id") else ["0"])
        r = {x["id"]: x for x in cs.scan(runner)}
        self.assertEqual(r["budget-seed-limits"]["status"], "BLOCK")
        self.assertEqual(r["budget-seed-limits"]["ids"], ["gbli_a"])
        self.assertEqual(r["supplier-sim-orders"]["status"], "OK")

    def test_missing_table_is_skipped(self):
        def runner(sql):
            raise RuntimeError('ERROR: relation "shipment" does not exist')
        r = cs.scan(runner)
        self.assertTrue(all(x["status"] == "SKIP" for x in r))

    def test_other_error_propagates(self):
        def runner(sql):
            raise RuntimeError("connection refused")
        with self.assertRaises(RuntimeError):
            cs.scan(runner)

    def test_env_checks(self):
        ids = {i for i, *_ in cs.env_checks({"STRIPE_TEST_SECRET_KEY": "sk_te" + "st_abc", "NODE_ENV": "development"})}
        self.assertIn("env-stripe-test-key", ids)
        self.assertIn("env-node-env", ids)
        self.assertIn("env-seo-noindex", ids)
        ok = cs.env_checks({"NODE_ENV": "production", "AC_ENVIRONMENT": "production", "STOREFRONT_INDEXING": "1"})
        self.assertEqual(ok, [])


if __name__ == "__main__":
    unittest.main()
