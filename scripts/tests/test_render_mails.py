import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "org"))
import render_mails  # noqa: E402

MAIL = {"id": "a/b", "locale": "nl-NL", "subject": "S <x>", "text": "t", "html": "<p>h</p>"}


class RenderMailsTest(unittest.TestCase):
    def test_writes_files_and_escaped_index(self):
        with tempfile.TemporaryDirectory() as d:
            names = render_mails.write_preview([MAIL, dict(MAIL, locale="de-DE")], Path(d))
            self.assertEqual(len(names), 2)
            index = (Path(d) / "index.html").read_text()
            self.assertIn("S &lt;x&gt;", index)
            self.assertTrue((Path(d) / names[0]).read_text() == "<p>h</p>")

    def test_empty_render_fails(self):
        with tempfile.TemporaryDirectory() as d:
            with self.assertRaises(ValueError):
                render_mails.write_preview([dict(MAIL, html="")], Path(d))

    @unittest.skipUnless((render_mails.BACKEND / "node_modules").exists(), "needs pnpm install")
    def test_all_templates_render_for_both_locales(self):
        mails = render_mails.load_mails()
        self.assertEqual({m["locale"] for m in mails}, {"nl-NL", "de-DE"})
        with tempfile.TemporaryDirectory() as d:
            self.assertEqual(len(render_mails.write_preview(mails, Path(d))), len(mails))


if __name__ == "__main__":
    unittest.main()
