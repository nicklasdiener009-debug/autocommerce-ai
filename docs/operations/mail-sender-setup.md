# Mail sender setup (one sender for all stores)

Status: proposed
Owner: CEO (PROMPT-009..015 lead)

One seller identity and one mail sender serve every store at launch (coordinator decision 13 Dec). The preflight ([env-reference.md](env-reference.md), `python3 scripts/ops/preflight.py`) fails in production when `MAIL_FROM`, `MAIL_SUPPORT_CONTACT` or `NOTIFY_OPERATOR_EMAIL` is unset, malformed or a placeholder (`example.*`, `.invalid`, `.test`, `localhost`, "changeme"). Values are never printed.

## Owner steps (paste, then one click each)
1. Pick one sending domain you own, for example `mail.<yourshop>.nl`. Choose a sender such as `Shop <hello@mail.<yourshop>.nl>`.
2. In the mail provider's dashboard, add the domain and click "Verify". It shows three DNS records.
3. At your DNS host, paste the records exactly as shown:
   - **SPF** (TXT on the sending domain): the provider's `v=spf1 include:<provider> ~all`. Only one SPF record per domain; merge if one exists.
   - **DKIM** (CNAME or TXT, name and value copied from the provider): lets receivers check the signature.
   - **DMARC** (TXT on `_dmarc.<domain>`): start with `v=DMARC1; p=none; rua=mailto:<your inbox>`. After two clean weeks of reports change `p=none` to `p=quarantine`.
4. Click "Verify" again until SPF and DKIM are green (DNS can take up to an hour).
5. Set in the production environment (names only here, values are yours):
   - `MAIL_TRANSPORT=smtp`, `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD` (from the provider)
   - `MAIL_FROM` (the sender from step 1), `MAIL_SUPPORT_CONTACT` (an inbox you read), `NOTIFY_OPERATOR_EMAIL` (alerts)
6. Run `python3 scripts/ops/preflight.py <env file>`; it must show no BLOCK for these names.
7. Send one test order mail to your own address and check the headers show `spf=pass dkim=pass dmarc=pass`.

No paid service is started by this document; choosing a provider and any plan is an owner decision (budget is EUR 0 until then).
