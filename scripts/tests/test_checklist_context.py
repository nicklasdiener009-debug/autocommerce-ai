import unittest

from scripts.org.checklist_context import render


class ChecklistContextTest(unittest.TestCase):
    def setUp(self):
        def row(key, status, agent="", deps=None, blocker=""):
            return dict(id=key, status=status, agent=agent, depends_on=deps or [],
                        blocker=blocker, title="Task " + key, history=["old evidence"])

        self.data = dict(last_reconciliation="REC-1", updated_at="today", requirements=[
            row("A", "VERIFIED"),
            row("B", "IN PROGRESS", "worker", ["A", "C", "missing"]),
            row("C", "NOT STARTED", blocker="needs decision"),
            row("D", "NOT STARTED", "worker"),
        ])

    def test_summary(self):
        output = render(self.data)
        self.assertIn("NOT STARTED: 2", output)
        self.assertIn("A=VERIFIED, C=NOT STARTED, missing=UNKNOWN", output)
        self.assertIn("needs decision", output)
        for omitted in ("Task A", "Task D", "old evidence"):
            self.assertNotIn(omitted, output)

    def test_scope_and_detail(self):
        output = render(self.data, ["worker", "B"])
        self.assertEqual(output.count("Task B"), 1)
        self.assertIn("Task D", output)
        self.assertNotIn("Task C", output)
        self.assertIn("old evidence", render(self.data, ["A"], detail=True))

    def test_bad_selector(self):
        with self.assertRaises(ValueError):
            render(self.data, ["B", "typo"])
