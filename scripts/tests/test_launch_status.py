import importlib.util, sys, unittest
from pathlib import Path

p = Path(__file__).resolve().parents[1] / "ops" / "launch_status.py"
spec = importlib.util.spec_from_file_location("launch_status", p)
ls = importlib.util.module_from_spec(spec); sys.modules["launch_status"] = ls; spec.loader.exec_module(ls)

GNG = "# t\n\n## Verdict: NO-GO until x\n\n## Owner decisions open\n| Item | Source | Needed |\n|---|---|---|\n| <b>VAT</b> | rep | go-live |\n\n## Launch env to-do\n| V | P | W |\n|---|---|---|\n| A_B | p | w |\n"


class LaunchStatus(unittest.TestCase):
    def test_render_escapes_and_shows_nogo(self):
        page = ls.render(GNG, [{"number": 1, "title": "<script>x</script>", "branch": "b", "head": "abc", "draft": True}], [["B1-01", "FAIL", "", "", "why"]], "now")
        self.assertIn("nogo", page)
        self.assertNotIn("<script>", page)
        self.assertNotIn("<b>VAT</b>", page)
        self.assertIn("&lt;b&gt;VAT&lt;/b&gt;", page)
        self.assertIn("A_B", page)
        self.assertNotIn("http", page)

    def test_empty_inputs(self):
        page = ls.render(GNG, [], [], "now")
        self.assertIn("no open pull requests", page)
        self.assertIn("nothing open", page)


if __name__ == "__main__":
    unittest.main()
