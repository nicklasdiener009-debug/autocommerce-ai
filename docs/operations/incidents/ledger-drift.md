# Alert: reconciliation_mismatch (SEV2): ledger drift

**Meaning.** The last finance reconciliation run found a discrepancy between the ledger and Stripe or orders (`capture_ref_mismatch`, `supplier_cost_*`, or exception `reconciliation_discrepancy`).
**Who acts.** Admin; owner for money decisions.
**Safe first step.** `GET /admin/ac/finance/reconciliations` and open the latest run for the discrepancy lines, then `GET /admin/ac/finance/entries` for the order. Decide whether the order or the ledger is wrong from Stripe and supplier evidence. Corrections are new compensating entries, never edits. Re-run `POST /admin/ac/finance/reconciliations` after the fix; it should come back clean.
**Do NOT.** Update or delete ledger rows (insert-only by design; triggers refuse it). Do not disable the triggers. Do not run a data repair without `pg_dump -Fc` first.
**Safe to ignore.** Only a discrepancy already explained and booked by a compensating entry; the next run clears it.
