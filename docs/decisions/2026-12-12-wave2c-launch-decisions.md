# Wave 2c launch decisions (B132-01)

Status: recorded, owner delegated routine decisions to the coordinator (2026-12-12)
Owner: coordinator (project owner informed afterwards)

Numbers D-060..D-071 are used because D-040..D-059 are reserved and partly taken on unmerged branches (D-043 kept as is). Renumber on merge if the register collides. The register ([decisions.md](../org/registers/decisions.md)) ends at D-051 on the merged tree and does not yet hold D-060..D-071; the contract section 17 ([commerce-operations.md](../architecture/commerce-operations.md)) states each rule with the code that implements it.

| ID | Decision | Rule |
|---|---|---|
| D-060 | F-06 order-ops M1 | A manual shipment on an order moves it to fulfilled. |
| D-061 | F1 promo overrun | A promotion used past its limit is honoured, an alert is raised, and checkout pre-checks the limit. |
| D-062 | GDPR G2 support replies | Sent support replies keep their text; recipient and personal data are anonymised. |
| D-063 | GDPR G5 order e-mail | The order e-mail is kept for fiscal retention, then anonymised. |
| D-064 | Retention period | 10 years per market for fiscal records. The accountant must confirm (owner to-do). |
| D-065 | Shipping refunds | Goodwill and return shipping refunds are capped at the shipping paid. Supplier-cancelled lines count as returned for the shipping refund. |
| D-066 | HSTS | No includeSubDomains and no preload. |
| D-067 | Margin floor | 20% floor, no category overrides. A missing cost counts as a breach. |
| D-068 | Stock mass-zero | A feed that zeroes most stock is held and an alert is raised. |
| D-069 | SEO indexing | Indexing tags are gated by `STOREFRONT_INDEXING`; default off. |
| D-070 | Dependencies | B114-11: jest 30 is held back. The tar vulnerability is accepted as exception EX-001. |
| D-071 | Redirects | No redirect rows before launch. Legacy handle redirects are off by default, opt-in per store. |

Evidence: batch briefs B119..B132 and reports in `/mnt/project-files/reports-0915/` (B111-03, B122-06, B124-07, B114-11, B127-07).
