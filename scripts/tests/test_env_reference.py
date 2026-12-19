import os
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "ops"))
import env_reference  # noqa: E402


class EnvReferenceTest(unittest.TestCase):
    def test_every_env_var_read_in_source_is_documented(self):
        self.assertEqual(env_reference.missing(), [], "add these to docs/operations/env-reference.md")

    def test_scanner_finds_known_vars(self):
        u = env_reference.used()
        self.assertIn("STRIPE_TEST_SECRET_KEY", u)
        self.assertIn("MAINTENANCE_MODE", u)
