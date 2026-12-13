import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "org"))
import check_game_day as g  # noqa: E402

ROW = "| 1 | X | `real.event` | do it | owner | [r](incident-response.md) |"


class GameDay(unittest.TestCase):
    def test_real_doc_passes(self):
        self.assertEqual(g.main(), 0)

    def test_unknown_event_fails(self):
        text = "\n".join(ROW.replace("1", str(i), 1) for i in range(1, 13))
        errs = g.check(text.replace("`real.event`", "`no.such_event`"), "real.event")
        self.assertTrue(any("not in code" in e for e in errs))

    def test_known_event_passes(self):
        rows = [f"| {i} | X | `real.event` | do | owner | [r](incident-response.md) |" for i in range(1, 13)]
        self.assertEqual(g.check("\n".join(rows), "xx real.event xx"), [])

    def test_gap_allowed_but_empty_not(self):
        rows = [f"| {i} | X | GAP: none | do | owner | [r](incident-response.md) |" for i in range(1, 13)]
        self.assertEqual(g.check("\n".join(rows), ""), [])
        rows[0] = "| 1 | X | nothing | do | owner | [r](incident-response.md) |"
        self.assertTrue(g.check("\n".join(rows), ""))

    def test_wrong_count_fails(self):
        self.assertTrue(g.check(ROW, "real.event"))


if __name__ == "__main__":
    unittest.main()
