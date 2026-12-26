# Records of processing activities (GDPR Art. 30)

Status: draft, self-reviewed against the GDPR text and the repository, not by a lawyer. Items marked UNVERIFIED are self-assessed and not checked against a primary source or a supervisory authority's guidance.
Owner: privacy owner (the seller named in the `LEGAL_SELLER_*` settings; owner to confirm).

The machine-readable inventory is [data-inventory.yaml](data-inventory.yaml); a unit test (`apps/backend/src/lib/privacy/__tests__/data-inventory.unit.spec.ts`) fails when a migration adds a column named like email, phone, address, name or ip without an entry there, or when an entry points at a column that no longer exists. Retention details live in [data-retention.md](../operations/data-retention.md) (one source of truth; this file links, not copies). Log handling: [log-privacy.md](../operations/log-privacy.md).

Basis for the record: GDPR Art. 30(1) lists controller identity, purposes, categories of data subjects and data, recipients, transfers to third countries, retention periods and security measures. Art. 30(5) may exempt small enterprises, but not where processing is not occasional; regular order processing is not occasional, so keep the record (UNVERIFIED reading).

## Controller
The seller for all stores at launch (decision: one seller and one mail sender for all stores). Name, address and contact come from `LEGAL_SELLER_*`. Representative and data protection officer: none appointed (UNVERIFIED that none is required for this size).

## Data subjects
Shop customers (guests, no accounts yet, D-016), contact-form senders, marketing subscribers, people sending a privacy request.

## Processing activities

| # | Activity | Data | Purpose | Legal basis (UNVERIFIED unless stated) | Retention | Recipients |
|---|---|---|---|---|---|---|
| 1 | Orders and fulfilment | Name, e-mail, shipping and billing address, phone if given, order lines (Medusa `order`, `order_address`) | Contract performance, delivery | Art. 6(1)(b) | 10 years per market for the order; e-mail anonymised after the fiscal period (G5); addresses not yet anonymised (open) | Supplier (name, address, items), Stripe, mail provider |
| 2 | Payments and refunds | Stripe references, amounts (`payment`, `refund_request`, finance ledger); no card data stored | Take payments, refunds, disputes | Art. 6(1)(b), 6(1)(c) | 10 years, ledger append-only | Stripe |
| 3 | Invoices and credit notes | Buyer name and addresses inside `ac_invoice.document`, numbers, amounts | Bookkeeping and invoicing duty | Art. 6(1)(c) | 10 years, never deleted by a job | Customer, tax authority on request |
| 4 | Guest order access | Hashes of access token and cart binding (`order_access`), signed order link | Let a guest view an order | Art. 6(1)(b) | With the order | none |
| 5 | Transactional mail | Order e-mail, status mails | Inform about the order | Art. 6(1)(b) | Not stored beyond the notification dispatch row (ids, status) | Mail provider (SMTP) |
| 6 | Support | Reply address (`intake_contact.email`), HMAC of address, message text (`support_message.body`), case ids | Answer requests | Art. 6(1)(b) | Address 365 days; inbound text 730 days after close; sent replies anonymised on erasure | Mail provider |
| 7 | Privacy requests | Request kind, status, free text `details`, identity state | Handle Art. 15 to 21 requests | Art. 6(1)(c) | Details 365 days after decision; record kept as proof | none |
| 8 | Marketing consent | Store-scoped HMAC of the address, purpose, status, evidence ref (`marketing_consent`); no address stored | Prove consent and honour withdrawal | Art. 6(1)(c) with Art. 7(1); sending itself needs Art. 6(1)(a) consent | Kept (append-only proof) | none until sending exists |
| 9 | Delivery tracking | Tracking number, carrier, status (`shipment`) | Show delivery status | Art. 6(1)(b) | With the order | Supplier, carrier |
| 10 | Admin and audit | Admin actor id, route, store (`admin_audit`, `order_ops_transition`, `support_case_event`); ids only, no free text | Security and accountability | Art. 6(1)(f) | Kept; UNVERIFIED whether a limit is needed | none |
| 11 | Logs | Application log (values that are not identifiers become `[redacted]`); HTTP access log with masked IP (/24 or /48), no user agent | Operate and secure the service | Art. 6(1)(f) | 14 days (D-046) | Hosting provider |
| 12 | Webhook handling | `processed_stripe_event` holds only event id and type. Raw webhook bodies and dead letters holding them are not stored (searched `src` for raw_body storage: none). If stored later, add the table to the inventory first | Idempotent Stripe events | Art. 6(1)(b) | With the order | Stripe |

## Processors and recipients
| Processor | Role | Data | Transfer outside EEA | Contract |
|---|---|---|---|---|
| Stripe | Payments | Payment data, buyer name and e-mail as sent by checkout | Possible (Stripe group); UNVERIFIED which mechanism | Stripe DPA, owner to accept in the Stripe dashboard (not done) |
| Supplier(s) | Fulfilment | Recipient name, address, phone if needed, items | Depends on supplier country; checked per supplier in [supplier-readiness.md](../operations/supplier-readiness.md) | DPA or terms per supplier, open |
| Mail provider (SMTP, provider not chosen) | Sending mails | Recipient address and mail content | Depends on provider | DPA when chosen, open |
| Hosting provider | VM, database, backups | Everything above | Depends on region; staging is a single EU VM (UNVERIFIED for production) | DPA when chosen, open |

## Security measures (Art. 32, summary)
Guest access only through signed links and token hashes; HMAC pseudonyms instead of addresses where matching is enough; append-only ledger and consent tables (DB triggers); log redaction and masked IPs; secrets only in environment variables; backups per [backup-restore.md](../operations/backup-restore.md). Detail: [security baseline](../security/security-baseline.md).

## Open points for the owner
1. Confirm the seller identity and that no DPO or representative is needed.
2. Accept the Stripe DPA and choose a mail and hosting provider with a DPA.
3. Retention years (10 for NL and DE) and the legal bases above are self-assessed; no lawyer or accountant is involved (owner decision), so treat them as UNVERIFIED.
4. Order addresses and any Medusa customer rows are not anonymised after the fiscal period yet.

## Keeping this current
Add a row to the inventory in the same change that adds personal data; the test enforces it for new columns named like email, phone, address, name or ip. Personal data under other column names (for example free text) is not caught by the test: review it by hand.
