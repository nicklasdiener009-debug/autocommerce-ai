"""Every service of the staging compose file has a size-capped json-file log (B150-04)."""
import re
import unittest
from pathlib import Path

COMPOSE = Path(__file__).resolve().parents[2] / "docker-compose.staging.yml"


def service_blocks(text: str) -> dict[str, str]:
    body = text[text.index("\nservices:") + len("\nservices:"):]
    body = re.split(r"\n(?=[a-z])", body)[0]  # up to the next top-level key
    parts = re.split(r"\n  (?=[a-z][\w-]*:\s*\n)", body)[1:]
    return {p.split(":", 1)[0]: p for p in parts}


class ComposeLogging(unittest.TestCase):
    def setUp(self):
        self.text = COMPOSE.read_text()

    def test_anchor_is_capped_json_file(self):
        m = re.search(r"x-logging: &logging\n(.*?)\n\n", self.text, re.S)
        self.assertIsNotNone(m)
        self.assertIn("driver: json-file", m.group(1))
        self.assertRegex(m.group(1), r'max-size: "\d+m"')
        self.assertRegex(m.group(1), r'max-file: "\d+"')

    def test_every_service_logs_through_the_anchor_or_the_backend_template(self):
        blocks = service_blocks(self.text)
        self.assertGreaterEqual(len(blocks), 8)
        for name, block in blocks.items():
            self.assertTrue(
                "logging: *logging" in block or "<<: *backend" in block,
                f"service {name} has no capped logging",
            )


if __name__ == "__main__":
    unittest.main()
