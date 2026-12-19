# Alert: EU OSS threshold near (planned signal, SEV3)

**Meaning.** Cross-border EU distance sales approach the EUR 10,000 yearly threshold (80 % warning). Above it, VAT is due in the customer's country and the owner should register for OSS.
**Who acts.** Owner with the tax self-review process.
**Safe first step.** Read the finance entries per destination country for the calendar year (`GET /admin/ac/finance/entries.csv`). Confirm the figure against the tax decision record (primary-source threshold). Register for OSS before the threshold is crossed, then switch VAT handling per the tax runbook.
**Do NOT.** Change VAT rates in the shop without the tax decision, or backdate invoices.
**Safe to ignore.** Below 80 % of the threshold.
Status: rule `oss_threshold` fires while the open `risk_review` exception from the daily job `ac-oss-threshold-alert` (B165-10, store `global`) has reason `oss_threshold_warn80` (SEV3) or `oss_threshold_over` (SEV2). Needs B165-10 merged to ever fire.
