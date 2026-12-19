"""B161-08: every backend route is in docs/architecture/api-routes.md with its auth class."""
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent.parent
sys.path.insert(0, str(ROOT / "scripts" / "ops"))
import route_inventory as ri  # noqa: E402


class RouteInventoryTest(unittest.TestCase):
    def test_doc_matches_routes_and_no_unexpected_public(self):
        self.assertEqual(ri.problems(), [])

    def test_auth_classes(self):
        self.assertTrue(ri.auth_class("/admin/ac/x").endswith("live admin actor"))
        self.assertEqual(ri.auth_class("/store/ac/x"), "store: publishable key")
        self.assertEqual(ri.auth_class("/hook"), "public")


if __name__ == "__main__":
    unittest.main()
