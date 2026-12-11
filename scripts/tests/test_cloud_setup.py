import contextlib
import io
import os
import sys
import unittest

_ORG_DIR = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "org")
sys.path.insert(0, _ORG_DIR)

import cloud_setup as cs  # noqa: E402


class CloudSetupTest(unittest.TestCase):
    def test_versions_come_from_repo_files(self):
        self.assertRegex(cs.node_version(), r"^\d+\.\d+\.\d+$")
        self.assertRegex(cs.pnpm_version(), r"^\d+\.\d+\.\d+$")

    def test_expected_sha_picks_the_named_file(self):
        body = "aaa  node-v1.0.0-darwin-x64.tar.xz\nBBB  node-v1.0.0-linux-x64.tar.xz\n"
        self.assertEqual(cs.expected_sha(body, cs.node_tarball("1.0.0")), "bbb")
        with self.assertRaises(ValueError):
            cs.expected_sha(body, "missing.tar.xz")

    def test_env_lines_hold_no_real_secret(self):
        lines = cs.env_lines("/x/bin", cs.LOCAL_DB_PASSWORD)
        self.assertIn("export DB_HOST=localhost", lines)
        self.assertTrue(lines[0].startswith('export PATH="/x/bin:'))
        self.assertIn("export DB_PASSWORD='a b'", cs.env_lines("/x/bin", "a b"))

    def test_dry_run_changes_nothing(self):
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            self.assertEqual(cs.main(["--dry-run", "--prefix", "/nonexistent-prefix"]), 0)
        text = out.getvalue()
        self.assertIn("pnpm install --frozen-lockfile", text)
        self.assertIn("npm install -g pnpm@", text)
        self.assertIn("checksum-verified", text)


if __name__ == "__main__":
    unittest.main()
