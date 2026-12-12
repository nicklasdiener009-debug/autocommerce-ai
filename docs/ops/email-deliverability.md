# Email deliverability and sending-domain runbook (B113-03)

Status: procedure only. Nothing here is active: mail is `MAIL_TRANSPORT=noop` or Mailpit today, budget is EUR 0 (D-011). A real relay and its cost need explicit owner approval (customer messages are a hard stop). Order of work around this file: [go-live-checklist.md](../operations/go-live-checklist.md).

## 1. What the code does (checked against the repo)
- Transport is chosen by `MAIL_TRANSPORT` = `smtp` | `memory` | `noop` (default `noop`, sends nothing). Source: `apps/backend/src/modules/notifications/providers/email/options.ts`.
- Identity: `MAIL_FROM` (default `AutoCommerce TEST <no-reply@example.invalid>`), `MAIL_ENV_LABEL` (default `TEST`), `MAIL_SUPPORT_CONTACT` (placeholder until set).
- SMTP: `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_REQUIRE_TLS`, `SMTP_USER`, `SMTP_PASSWORD`. Any host other than mailpit/localhost/127.0.0.1 needs `SMTP_SECURE=true` or `SMTP_REQUIRE_TLS=true`, otherwise startup refuses (`apps/backend/.env.example`). Never log or commit the password.
- Operator and owner mail: `NOTIFY_OPERATOR_EMAIL`, `OWNER_ALERT_EMAIL`, `OWNER_DIGEST_EMAIL`.
- Seller identity in mails and legal pages: `LEGAL_SELLER_*` (storefront). Placeholders must be replaced before any real mail.

## 2. Sender identity (owner fills in, nothing invented here)
| Item | Placeholder | Decide |
|---|---|---|
| Sending domain | `[SENDING_DOMAIN]` | a subdomain such as `mail.[domain]` keeps the main domain reputation separate |
| From address | `no-reply@[SENDING_DOMAIN]` | transactional only |
| Reply/support | `[SUPPORT_ADDRESS]` | a mailbox someone reads; goes into `MAIL_SUPPORT_CONTACT` |
| Relay | `[RELAY_PROVIDER]` | needs approval and a price check; free tiers have volume caps |

## 3. DNS records (at the registrar or DNS host)
Do these in order. Each has a verify command; run it from any machine, replacing the placeholder.
1. **SPF** (one TXT at `[SENDING_DOMAIN]`; exactly one SPF record per name): `v=spf1 include:[RELAY_SPF_INCLUDE] -all`. Start with `~all` while testing, switch to `-all` once DMARC reports are clean. Verify: `dig +short TXT [SENDING_DOMAIN]`.
2. **DKIM**: the relay gives a selector and a public key (CNAME or TXT at `[SELECTOR]._domainkey.[SENDING_DOMAIN]`). Enable signing in the relay. Verify: `dig +short TXT [SELECTOR]._domainkey.[SENDING_DOMAIN]`, and the header `dkim=pass` in a received test mail.
3. **DMARC** (TXT at `_dmarc.[SENDING_DOMAIN]`): start `v=DMARC1; p=none; rua=mailto:[DMARC_REPORT_MAILBOX]`. After two clean weeks move to `p=quarantine`, later `p=reject`. Verify: `dig +short TXT _dmarc.[SENDING_DOMAIN]`.
4. **Alignment**: the From domain must match the SPF or DKIM domain, or DMARC fails even when SPF and DKIM pass.
5. **Reverse DNS and TLS** are the relay's job; confirm in its docs, not here.
6. Use a test inbox (several providers) and read the full headers: `spf=pass`, `dkim=pass`, `dmarc=pass`.

## 4. Test with the mail catcher before any real send
1. Staging already ships Mailpit (`docker-compose.staging.yml`, SMTP on `mailpit:1025`, internal network, no internet). Set `MAIL_TRANSPORT=smtp`, `SMTP_HOST=mailpit` (local dev: `127.0.0.1`), `SMTP_PORT=1025`.
2. Trigger an order through the staging journey ([staging-runbook.md](../operations/staging-runbook.md)); open the Mailpit UI and check subject, `From`, links, German and English copy, and the env label.
3. Only then, and only with owner approval, point one test mailbox of the owner at the real relay with `MAIL_TRANSPORT=smtp` and a TLS flag. Send to the owner's own address only.
4. Roll back: `MAIL_TRANSPORT=noop`, restart backend and worker.

## 5. Bounces and complaints
Open gap, state it plainly: the repo has no inbound bounce or complaint handler (grep for bounce/complaint/suppress in `modules/notifications` finds nothing). Until one exists:
- Use the relay's bounce and complaint webhook or report, check it daily during the first week, and by hand stop mailing any address that hard-bounced or complained.
- Keep the complaint rate below 0.1% and bounces below 2%; pause sending (`MAIL_TRANSPORT=noop`) if exceeded.
- Marketing mail is a separate step with consent (see go-live-checklist section on customer messages); transactional mail must not carry promotion.
- Follow-up brief suggestion: a suppression list consulted by the notification dispatch, fed by the relay webhook.

## 6. Go-live gate
- [ ] SPF, DKIM, DMARC pass on a test mail (section 3 step 6)
- [ ] `LEGAL_SELLER_*` and `MAIL_SUPPORT_CONTACT` are real values
- [ ] Mailpit run looked right (section 4)
- [ ] Owner approved relay and cost in writing
- [ ] Bounce routine named (section 5)
