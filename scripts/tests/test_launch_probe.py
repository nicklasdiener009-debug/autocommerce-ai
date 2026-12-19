import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "ops"))
import launch_probe as lp  # noqa: E402

FRESH = {j: 1.0 for j in lp.JOB_MAX_AGE}


class LaunchProbeTest(unittest.TestCase):
    def test_quiet_when_all_fine(self):
        self.assertEqual(lp.evaluate(True, ["[checkout] start.created x=1"], FRESH), [])

    def test_health_down(self):
        self.assertIn(("P1", "backend_down"), lp.evaluate(False, [], FRESH))

    def test_every_event_rule_fires(self):
        for fragment, rule, sev in lp.EVENT_RULES:
            self.assertIn((sev, rule), lp.evaluate(True, [fragment + " id=1"], FRESH))

    def test_operator_notification_undelivered_is_p1(self):
        got = lp.evaluate(True, ["[notifications] notification.failed id=d1"], FRESH)
        self.assertIn(("P1", "operator_notification_undelivered"), got)

    def test_supplier_errors_and_stock_hold_fire_p2(self):
        for line, rule in [
            ("[supplier-sync] supplier_http_failed supplier=s1 status=503", "supplier_http_failed"),
            ("[supplier-sync] supplier_stock_mass_zero_held supplier=s1 hold=h1", "stock_mass_zero_held"),
        ]:
            self.assertEqual(lp.evaluate(True, [line], FRESH), [("P2", rule)])

    def test_rejected_burst_needs_more_than_five(self):
        line = lp.REJECTED + " reason=invalid_signature"
        self.assertEqual(lp.evaluate(True, [line] * 5, FRESH), [])
        self.assertIn(("P2", "webhook_rejected_burst"), lp.evaluate(True, [line] * 6, FRESH))

    def test_stale_or_unknown_job(self):
        ages = dict(FRESH)
        ages["ac-detect-unreconciled-payments"] = 16
        del ages["ac-notification-retries"]
        got = lp.evaluate(True, [], ages)
        self.assertIn(("P1", "stale_job:ac-detect-unreconciled-payments"), got)
        self.assertIn(("P1", "stale_job:ac-notification-retries"), got)


if __name__ == "__main__":
    unittest.main()
