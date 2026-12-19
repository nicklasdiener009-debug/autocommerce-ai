# Alert: EU OSS threshold near (planned signal, SEV3)

**Meaning.** Cross-border EU distance sales approach the EUR 10,000 yearly threshold (80 % warning). Above it, VAT is due in the customer's country and the owner should register for OSS.
**Who acts.** Owner with the tax self-review process.
**Safe first step.** Read the finance entries per destination country for the calendar year (`GET /admin/ac/finance/entries.csv`). Confirm the figure against the tax decision record (primary-source threshold). Register for OSS before the threshold is crossed, then switch VAT handling per the tax runbook.
**Do NOT.** Change VAT rates in the shop without the tax decision, or backdate invoices.
**Safe to ignore.** Below 80 % of the threshold.
Status: alert not in `main` yet; see the OSS brief B165-10 for the planned rule.
