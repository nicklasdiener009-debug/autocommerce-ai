import re
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
DOCS = ROOT / "docs"
# One level of each directory is indexed; deeper trees (reports, prompts, templates, reviews) are not.
INDEXED_DIRS = [
    "architecture", "engineering", "operations", "security", "i18n",
    "org", "org/registers", "org/procedures",
]


def linked(index_text):
    out = set()
    for target in re.findall(r"\]\(([^)#\s]+)", index_text):
        if not target.startswith(("http", "/")):
            out.add((DOCS / target).resolve())
    return out


class DocsIndexTest(unittest.TestCase):
    def test_every_doc_is_linked_from_the_index(self):
        links = linked((DOCS / "INDEX.md").read_text())
        files = [p for p in DOCS.glob("*.md") if p.name != "INDEX.md"]
        for d in INDEXED_DIRS:
            files += sorted((DOCS / d).glob("*.md"))
        missing = sorted(str(p.relative_to(DOCS)) for p in files if p.resolve() not in links)
        self.assertEqual(missing, [], "add these files to docs/INDEX.md")

    def test_index_links_resolve(self):
        for p in linked((DOCS / "INDEX.md").read_text()):
            self.assertTrue(p.exists(), str(p))

    def test_index_states_the_real_ops_directory(self):
        text = (DOCS / "INDEX.md").read_text()
        self.assertIn("`docs/operations`", text)
        self.assertTrue((DOCS / "operations").is_dir())
        self.assertFalse((DOCS / "ops").exists(), "docs/ops must be docs/operations")


if __name__ == "__main__":
    unittest.main()
