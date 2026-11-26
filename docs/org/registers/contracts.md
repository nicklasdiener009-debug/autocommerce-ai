# Integration contracts
None yet. Product interfaces start in PROMPT-001+. Organisation-level contract:
- Checklist db schema (all prompt checklists): collections `reqs`, `improvements`, `reconcile_requests`, `reconciliations`, doc `meta/main`. Fields of a req: id, section, original, action, deliverable, agent, deps[], verify, evidence, status, review_notes, history[{at, from, to, note}], mandatory(bool), order.
