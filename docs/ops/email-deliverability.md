# Email deliverability and sender domain checklist

Status: proposed (B127-04, docs only; nothing is sent and no DNS is changed)
Owner: Owner (CEO prepares; choosing a mail relay and changing DNS are owner decisions)

What has to be true before AutoCommerce sends real customer mail from its own domain. Today every environment uses `MAIL_TRANSPORT=noop` (renders, sends nothing) or Mailpit on staging, and the budget is EUR 0 (D-011). The order of switches is in [activation-checklist.md](../operations/activation-checklist.md) and [go-live-checklist.md](../operations/go-live-checklist.md); this file covers the mail parts only.

## 1. Sender configuration (env names)

Read by `apps/backend/src/modules/notifications/providers/email/options.ts`; examples in `apps/backend/.env.example`.

| Variable                                        | Meaning                                                                                   | Launch value                                              |
| ----------------------------------------------- | ----------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| `MAIL_TRANSPORT`                                | `noop` (default), `memory` (tests), `smtp`. Anything else falls back to `noop`.           | `smtp`                                                    |
| `MAIL_FROM`                                     | From header, e.g. `Shop name <orders@mail.example.com>`                                   | address on the sender domain from section 2               |
| `MAIL_ENV_LABEL`                                | Banner/subject label (`TEST`, `STAGING`)                                                  | empty or not set in production (check the rendered mail)  |
| `MAIL_SUPPORT_CONTACT`                          | Support contact printed in every mail                                                     | real support address                                      |
| `SMTP_HOST`, `SMTP_PORT`                        | Relay; default `127.0.0.1:1025` (catcher)                                                 | relay host, 587 or 465                                    |
| `SMTP_SECURE` / `SMTP_REQUIRE_TLS`              | Any host other than mailpit/localhost needs one of them `true`; startup refuses otherwise | `SMTP_REQUIRE_TLS=true` (587) or `SMTP_SECURE=true` (465) |
| `SMTP_USER`, `SMTP_PASSWORD`                    | Relay login (secret, by name only)                                                        | from the relay                                            |
| `NOTIFY_OPERATOR_EMAIL`                         | Payment-unreconciled alerts                                                               | operator inbox                                            |
| `OWNER_DIGEST_EMAIL` (else `OWNER_ALERT_EMAIL`) | Weekly owner digest                                                                       | owner inbox                                               |
| `ORDER_LINK_SECRET`                             | Signs the order-status link in customer mail; unset = no link                             | 32+ characters                                            |

Preflight `MAIL_TRANSPORT` now accepts `smtp` and `noop` (the runtime values; `memory` is tests only and refused outside tests; B128-07).

## 2. Sender domain and DNS

Use a subdomain for sending (for example `mail.<shop domain>`) so the shop's main domain reputation and any office mail stay separate. One sender domain per store brand; each needs the records below.

- **SPF**: one TXT record on the sender domain: `v=spf1 include:<relay's SPF domain> -all`. Only one SPF record per name; at most 10 DNS lookups in total.
- **DKIM**: the relay gives a selector and a public key; publish it as TXT (or CNAME) at `<selector>._domainkey.<sender domain>`. Use 2048-bit keys. The DKIM `d=` domain must match the From domain (or its parent) for DMARC alignment.
- **DMARC**: TXT at `_dmarc.<sender domain>`. Start with `v=DMARC1; p=none; rua=mailto:<reports inbox>; adkim=r; aspf=r`, read the reports for two to four weeks, then move to `p=quarantine` and later `p=reject`. Big mailbox providers require at least `p=none` for bulk senders.
- **Return-Path / bounce domain**: let the relay use a custom bounce (MAIL FROM) subdomain on the sender domain so SPF aligns too.
- **Reverse DNS and TLS** are the relay's job; confirm the relay offers TLS on submission (it must, see `SMTP_REQUIRE_TLS`).

Check with any DNS lookup tool after publishing (TXT for the sender domain, `_dmarc`, and the DKIM selector). Keep the records in the owner's DNS notes, not in this repo.

## 3. Bounces and complaints

The provider-agnostic webhook `POST /hooks/email-events` (B115-01, fix round B116-10; doc `docs/ops/email-bounces.md` on that branch, not yet on the 2c head) turns hard bounces and complaints into suppressions. Launch steps:

1. Set `AC_EMAIL_EVENTS_SECRET` (32+ characters). Unset: the route answers 503 and writes nothing.
2. Point the relay's bounce and complaint webhook (or a small adapter) at the route, with the `x-ac-signature` HMAC header and the store id in the event.
3. Send one signed test event on staging and check the suppression row and the audit line (subject key only, never the address).

Behaviour to expect: a hard bounce or complaint stops all marketing and newsletter mail; customer order mail is skipped only after a hard bounce (reason `hard_bounced`, an ops exception opens). Soft bounces are ignored and left to the relay's retries. Keep the complaint rate under 0.1 % (mailbox provider limit 0.3 %).

## 4. Unsubscribe headers

- **Order and lifecycle mail** (`order-confirmation`, `order-shipped`, `order-cancelled`, `refund-issued`, `return-received`, `return-approved`, `return-rejected`, `privacy-completed`) is transactional. It needs no unsubscribe link or header and must not carry marketing content; if any marketing block is ever added, it becomes marketing mail.
- **Newsletter confirmation** (`newsletter-confirm`) is a double opt-in request: no unsubscribe link, because nothing is subscribed until the link is clicked (see the template comment in `apps/backend/src/modules/notifications/templates/customer.ts`).
- **Marketing and newsletter mail**: not sent today (campaigns produce mock sends only, and `marketing_email.send` is still a proposed catalogue entry). Before the first real marketing send, the provider must add `List-Unsubscribe: <https://...one-click URL...>, <mailto:...>` and `List-Unsubscribe-Post: List-Unsubscribe=One-Click` (RFC 8058), the one-click URL must withdraw consent through the existing unsubscribe flow without a login, and the visible unsubscribe link stays in the body. Done (B128-07): the provider (`providers/email/list-unsubscribe.ts`) adds both headers only for marketing templates (`campaign`, `newsletter`) when `data.list_unsubscribe_url` is an https URL; transactional templates never get them. The one-click target is `POST /store/ac/marketing/consent/unsubscribe?store_id&subject_key&token` (signed with `MARKETING_CONSENT_HASH_KEY`, reuses the unsubscribe flow, no login). The real campaign sender must build the URL with `signUnsubscribeToken` when it is wired.

## 5. Test-send procedure on staging (no real recipients)

1. Staging runs `MAIL_TRANSPORT=smtp` against Mailpit (`mailpit:1025`, internal `mail` network; see [staging-runbook.md](../operations/staging-runbook.md)). Never point staging at a real relay without an owner decision.
2. Place a Stripe TEST order on the staging storefront; check in Mailpit that the order confirmation arrives with the `[STAGING]` label, the correct From, the support contact and a working order-status link.
3. Move the same TEST order through shipment, cancellation or refund with the existing staging admin steps (see the launch rehearsal in [launch-rehearsal.md](../operations/launch-rehearsal.md)) and check each mail in Mailpit.
4. Send one signed bounce event (section 3) for a synthetic address and confirm the next customer mail to it is skipped with `hard_bounced`.
5. Relay check (only after the owner chose a relay): send one mail to an owner-controlled inbox, open the raw headers and confirm `spf=pass`, `dkim=pass`, `dmarc=pass` and TLS. Optionally use a free header checker. Never send to customers or bought lists.

## 6. Owner decisions before launch

- Choose a mail relay within the EUR 0 budget (or approve spending), and the sender subdomain per store.
- Publish SPF, DKIM and DMARC records; choose the DMARC report inbox.
- Approve the switch to `MAIL_TRANSPORT=smtp` in production (activation checklist).
