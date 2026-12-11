# Integration contracts

Status: authoritative
Owner: CEO

None yet. Product interfaces start in PROMPT-001+. Organisation-level contract:
- Checklist db schema (all prompt checklists): collections `reqs`, `improvements`, `reconcile_requests`, `reconciliations`, doc `meta/main`. Fields of a req: id, section, original, action, deliverable, agent, deps[], verify, evidence, status, review_notes, history[{at, from, to, note}], mandatory(bool), order.

Product contracts: [product-lifecycle.md](../../architecture/product-lifecycle.md) (PROMPT-004..008) and [commerce-operations.md](../../architecture/commerce-operations.md) (PROMPT-009..015).

## Change log
- 2026-11-26 Migrated into repository docs/org (PROMPT-001, T-001-01); paths updated; no rule changed.
- 2026-12-11 PROMPT-009..015 lead: pointers to the product contracts.
