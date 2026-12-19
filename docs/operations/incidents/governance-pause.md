# Alert: governance_pause (SEV2)

**Meaning.** A pause switch is active (orders, supplier orders, ads, prices, publishing or emails stop; fail closed).
**Who acts.** Owner lifts it; anyone may activate it.
**Safe first step.** `GET /admin/ac/governance/pauses?active_only=true` to see which scope and why ([incident-response.md](../incident-response.md) section 3). Fix the cause first, then lift it with a signed-in admin user (API keys get 403).
**Do NOT.** Lift a pause to make the alert go away before the cause is understood. After a backup restore re-activate the pause, because it lives in `pause_switch_event`.
**Safe to ignore.** A pause you activated yourself and still want; the alert is the reminder it is on.
