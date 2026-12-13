import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "org"))
import check_capsules as cc  # noqa: E402


def repo(files):
    tmp = tempfile.TemporaryDirectory()
    root = Path(tmp.name)
    for rel, content in files.items():
        p = root / rel
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(content, encoding="utf-8")
    return tmp, root


CAP = """# Capsule: x
Last verified: abc12345 (branch main). Paths under apps/backend/.

## Entry points and key files
- src/lib/a/{one,two}.ts
- apps/storefront/app/page.tsx

## Test commands
- Scope: src/lib/a
- Typecheck/lint: `pnpm typecheck`
"""


class CheckCapsules(unittest.TestCase):
    def test_existing_paths_pass_and_braces_expand(self):
        tmp, root = repo({
            "docs/org/capsules/x.md": CAP,
            "apps/backend/src/lib/a/one.ts": "",
            "apps/backend/src/lib/a/two.ts": "",
            "apps/storefront/app/page.tsx": "",
        })
        with tmp:
            self.assertEqual(cc.check(root), [])

    def test_missing_path_fails(self):
        tmp, root = repo({
            "docs/org/capsules/x.md": CAP,
            "apps/backend/src/lib/a/one.ts": "",
            "apps/storefront/app/page.tsx": "",
        })
        with tmp:
            problems = cc.check(root)
            self.assertEqual(len(problems), 1)
            self.assertIn("src/lib/a/{one,two}.ts", problems[0])
            self.assertEqual(cc.main(["--root", str(root)]), 1)

    def test_unmerged_capsule_and_readme_are_skipped(self):
        tmp, root = repo({
            "docs/org/capsules/x.md": CAP.replace("(branch main)", "(branch t, unmerged)"),
            "docs/org/capsules/README.md": "## Entry points\n- src/nope/x.ts\n",
        })
        with tmp:
            self.assertEqual(cc.check(root), [])


if __name__ == "__main__":
    unittest.main()
