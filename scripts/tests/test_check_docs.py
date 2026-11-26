import contextlib
import io
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path

SCRIPTS_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(SCRIPTS_DIR))

import check_docs as cd  # noqa: E402


class Repo:
    """Temporary fixture repository."""

    def __init__(self, files, manifest=None):
        self._tmp = tempfile.TemporaryDirectory()
        self.root = Path(self._tmp.name)
        for rel, content in files.items():
            p = self.root / rel
            p.parent.mkdir(parents=True, exist_ok=True)
            p.write_text(content, encoding="utf-8")
        self.manifest = self.root / "manifest.json"
        self.manifest.write_text(json.dumps(manifest or {}), encoding="utf-8")

    def run(self, only_existing=False):
        return cd.run(self.root, self.manifest, only_existing)

    def main(self, *extra):
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            code = cd.main(["--root", str(self.root), "--manifest", str(self.manifest), *extra])
        return code, out.getvalue()

    def close(self):
        self._tmp.cleanup()


class CheckCase(unittest.TestCase):
    def repo(self, files, manifest=None):
        r = Repo(files, manifest)
        self.addCleanup(r.close)
        return r


class LinkTests(CheckCase):
    def test_valid_links_pass(self):
        r = self.repo({
            "docs/a.md": "# A\n\n[b](b.md) [sec](b.md#second-part) [self](#a) [dir](sub/)\n",
            "docs/b.md": "# B\n\n## Second part\n",
            "docs/sub/x.md": "# X\n",
        })
        self.assertEqual(r.run(), [])

    def test_broken_file_link_fails(self):
        r = self.repo({"docs/a.md": "# A\n\n[gone](missing.md)\n"})
        probs = r.run()
        self.assertEqual(len(probs), 1)
        self.assertTrue(probs[0].startswith("docs/a.md:3:"), probs)
        self.assertIn("missing.md", probs[0])

    def test_broken_anchor_fails(self):
        r = self.repo({"docs/a.md": "# A\n[x](b.md#nope)\n", "docs/b.md": "# B\n"})
        probs = r.run()
        self.assertEqual(len(probs), 1)
        self.assertIn("anchor", probs[0])

    def test_broken_same_file_anchor_fails(self):
        r = self.repo({"docs/a.md": "# A\n[x](#nope)\n"})
        self.assertEqual(len(r.run()), 1)

    def test_github_slug_rules(self):
        self.assertEqual(cd.github_slug("Hello, World! (v2)"), "hello-world-v2")
        self.assertEqual(cd.github_slug("`code` and [link](x.md)"), "code-and-link")
        self.assertEqual(cd.github_slug("A  B"), "a--b")
        r = self.repo({
            "docs/a.md": "# A\n[1](b.md#dup) [2](b.md#dup-1) [3](b.md#a--b) [4](b.md#dup-2)\n",
            "docs/b.md": "# B\n## Dup\n## Dup\n## A  B\n",
        })
        probs = r.run()
        self.assertEqual(len(probs), 1)
        self.assertIn("dup-2", probs[0])

    def test_external_links_ignored(self):
        r = self.repo({"docs/a.md": "# A\n[w](https://x.invalid/nope) [m](mailto:a@b.c) [h](http://x.invalid)\n"})
        self.assertEqual(r.run(), [])

    def test_code_spans_and_fences_ignored(self):
        r = self.repo({
            "docs/a.md": "# A\n`[x](missing.md)`\n\n```\n[y](missing2.md)\n```\n\n~~~\n[z](m3.md)\n~~~\n",
        })
        self.assertEqual(r.run(), [])

    def test_link_after_fence_is_checked(self):
        r = self.repo({"docs/a.md": "# A\n```\ncode\n```\n[y](missing.md)\n"})
        probs = r.run()
        self.assertEqual(len(probs), 1)
        self.assertIn(":5:", probs[0])

    def test_headings_in_fences_do_not_create_anchors(self):
        r = self.repo({
            "docs/a.md": "# A\n[x](b.md#fake)\n",
            "docs/b.md": "# B\n```\n# Fake\n```\n",
        })
        self.assertEqual(len(r.run()), 1)

    def test_relative_to_file_and_parent_dirs(self):
        r = self.repo({"docs/x/a.md": "# A\n[up](../b.md)\n", "docs/b.md": "# B\n"})
        self.assertEqual(r.run(), [])

    def test_title_and_percent_encoding(self):
        r = self.repo({"docs/a.md": '# A\n[x](my%20file.md "title")\n', "docs/my file.md": "# M\n"})
        self.assertEqual(r.run(), [])

    def test_non_md_anchor_not_checked(self):
        r = self.repo({"docs/a.md": "# A\n[x](code.py#L10)\n", "docs/code.py": "x = 1\n"})
        self.assertEqual(r.run(), [])


class RequiredDocTests(CheckCase):
    MANIFEST = {"required_documents": ["README.md", "docs/a.md"]}

    def test_all_present_passes(self):
        r = self.repo({"README.md": "# R\n", "docs/a.md": "# A\n"}, self.MANIFEST)
        self.assertEqual(r.run(), [])

    def test_missing_fails(self):
        r = self.repo({"README.md": "# R\n"}, self.MANIFEST)
        self.assertEqual(r.run(), ["docs/a.md:1: required document missing"])
        code, out = r.main()
        self.assertEqual(code, 1)
        self.assertIn("docs/a.md:1: required document missing", out)

    def test_only_existing_skips_missing(self):
        r = self.repo({"README.md": "# R\n"}, self.MANIFEST)
        self.assertEqual(r.run(only_existing=True), [])
        code, out = r.main("--only-existing")
        self.assertEqual((code, out), (0, ""))

    def test_only_existing_still_checks_links(self):
        r = self.repo({"README.md": "# R\n[x](nope.md)\n"}, self.MANIFEST)
        self.assertEqual(len(r.run(only_existing=True)), 1)


class DuplicateAuthoritativeTests(CheckCase):
    def doc(self, status, topic):
        return f"# T\n\nStatus: {status}\nOwner: CEO\nTopic: {topic}\n\nbody\n"

    def test_distinct_topics_pass(self):
        r = self.repo({
            "docs/a.md": self.doc("authoritative", "git"),
            "docs/b.md": self.doc("authoritative", "ci"),
        })
        self.assertEqual(r.run(), [])

    def test_same_topic_non_authoritative_passes(self):
        r = self.repo({
            "docs/a.md": self.doc("authoritative", "git"),
            "docs/b.md": self.doc("superseded", "git"),
            "docs/c.md": self.doc("proposed", "git"),
        })
        self.assertEqual(r.run(), [])

    def test_duplicate_authoritative_fails(self):
        r = self.repo({
            "docs/a.md": self.doc("authoritative", "git"),
            "docs/b.md": self.doc("Authoritative", "Git"),
        })
        probs = r.run()
        self.assertEqual(len(probs), 2)
        self.assertTrue(all("duplicate authoritative" in p for p in probs))

    def test_no_topic_is_not_duplicate(self):
        body = "# T\n\nStatus: authoritative\nOwner: CEO\n"
        r = self.repo({"docs/a.md": body, "docs/b.md": body})
        self.assertEqual(r.run(), [])

    def test_front_block_only_under_h1(self):
        text = "# T\n\nintro\n\nStatus: authoritative\nTopic: git\n"
        r = self.repo({"docs/a.md": text, "docs/b.md": text})
        self.assertEqual(r.run(), [])


class RequiredSectionTests(CheckCase):
    MANIFEST = {"required_sections": {"docs/a.md": ["Change log", "Scope"]}}

    def test_sections_present_pass(self):
        r = self.repo({"docs/a.md": "# A\n## Scope\n### change log\n"}, self.MANIFEST)
        self.assertEqual(r.run(), [])

    def test_missing_section_fails(self):
        r = self.repo({"docs/a.md": "# A\n## Scope\n"}, self.MANIFEST)
        probs = r.run()
        self.assertEqual(probs, ["docs/a.md:1: required section 'Change log' missing"])

    def test_heading_in_code_fence_does_not_count(self):
        r = self.repo({"docs/a.md": "# A\n## Scope\n```\n## Change log\n```\n"}, self.MANIFEST)
        self.assertEqual(len(r.run()), 1)

    def test_absent_doc_reported_only_as_missing_document(self):
        manifest = dict(self.MANIFEST, required_documents=["docs/a.md"])
        r = self.repo({"README.md": "# R\n"}, manifest)
        self.assertEqual(r.run(), ["docs/a.md:1: required document missing"])
        self.assertEqual(r.run(only_existing=True), [])


class RealManifestTests(unittest.TestCase):
    def test_manifest_is_valid_json_with_prompt001_documents(self):
        data = json.loads((SCRIPTS_DIR / "docs_manifest.json").read_text(encoding="utf-8"))
        required = set(data["required_documents"])
        for p in (
            "README.md", "CLAUDE.md", "docs/org/06-project-foundation-audit.md",
            "docs/architecture/system-overview.md", "docs/engineering/ci-cd.md",
            "docs/security/security-baseline.md",
        ):
            self.assertIn(p, required)


if __name__ == "__main__":
    unittest.main()
