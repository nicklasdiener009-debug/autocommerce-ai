# Environment variable reference

Status: active
Owner: lead

Every environment variable read by the backend and storefront source. A test (`scripts/tests/test_env_reference.py`, script `scripts/ops/env_reference.py`) fails when source reads a variable that is not listed here. Required values and defaults for go-live: [go-live-checklist.md](go-live-checklist.md) section B. Never write values here.

| Variable | First read in | Note |
|---|---|---|
| `AC_E2E_FIXTURES` | `apps/backend/src/workflows/marketing-ops/sources.ts` | see source and go-live checklist |
| `AC_ENVIRONMENT` | `apps/backend/src/lib/ops/governance-port.ts` | environment label shown to the owner |
| `AC_EVENTS_QUEUE` | `apps/backend/medusa-config.ts` | test-only: per-process event-bus queue name for integration runs; leave unset in production |
| `ADMIN_CORS` | `apps/backend/medusa-config.ts` | see source and go-live checklist |
| `ADMIN_SESSION_TTL_HOURS` | `apps/backend/src/lib/auth/ttl.ts` | admin session cookie lifetime, 1-24 h, default 8 (B119-03) |
| `AI_BUDGET_EUR` | `apps/backend/src/lib/ai/index.ts` | see source and go-live checklist |
| `AI_PROVIDER` | `apps/backend/src/lib/ai/index.ts` | see source and go-live checklist |
| `ALERT_WEBHOOK_ENABLED` | `apps/backend/src/lib/alerts/medusa.ts` | see source and go-live checklist |
| `ALERT_WEBHOOK_URL` | `apps/backend/src/lib/alerts/medusa.ts` | see source and go-live checklist |
| `AUTH_CORS` | `apps/backend/medusa-config.ts` | see source and go-live checklist |
| `AUTH_JWT_TTL_HOURS` | `apps/backend/src/lib/auth/ttl.ts` | admin bearer token lifetime, 1-24 h, default 8 (B119-03) |
| `CATALOGUE_GPSR_REQUIRED` | `apps/backend/src/lib/product-safety/index.ts` | GPSR safety data required to sell; on by default, `0` only outside production |
| `CATALOGUE_IMAGE_HOSTS` | `apps/backend/src/lib/supplier/connectors/normalising-hooks.ts` | see source and go-live checklist |
| `CATALOGUE_IMPORT_SALES_CHANNEL` | `apps/backend/src/lib/validation/run/medusa.ts` | see source and go-live checklist |
| `CATALOGUE_IMPORT_SHIPPING_PROFILE` | `apps/backend/src/modules/catalogue-import/lib/state.ts` | see source and go-live checklist |
| `CATALOGUE_IMPORT_STOCK_LOCATION` | `apps/backend/src/lib/supplier/sync/medusa.ts` | see source and go-live checklist |
| `CHECKOUT_RETURN_SECRET_PREVIOUS` | `apps/backend/src/modules/stripe-checkout/client.ts` | see source and go-live checklist |
| `CHECKOUT_RETURN_SECRET` | `apps/backend/src/modules/stripe-checkout/client.ts` | see source and go-live checklist |
| `COOKIE_SECRET` | `apps/backend/medusa-config.ts` | secret; never commit |
| `DATABASE_URL` | `apps/backend/medusa-config.ts` | Postgres connection string; secret |
| `DATA_RETENTION` | `apps/backend/src/lib/retention/policy.ts` | off|dry|on; run dry first |
| `DISABLE_MEDUSA_ADMIN` | `apps/backend/medusa-config.ts` | see source and go-live checklist |
| `DROPSHIP_TRANSPORT_BY` | `apps/backend/src/lib/invoicing/vat-scheme.ts` | seller|supplier; unset = OSS review ([vat-oss.md](vat-oss.md)) |
| `FINANCE_LEDGER_BACKFILL` | `apps/backend/src/jobs/finance-ledger-backfill.ts` | see source and go-live checklist |
| `FINANCE_LEDGER_BACKFILL_DAYS` | `apps/backend/src/jobs/finance-ledger-backfill.ts` | see source and go-live checklist |
| `IMAGE_MIRROR_BACKFILL_APPLY` | `apps/backend/src/scripts/image-mirror-backfill.ts` | `1` writes the backfill; default is a dry run ([image-mirror.md](image-mirror.md)) |
| `IMAGE_MIRROR_BACKFILL_LIMIT` | `apps/backend/src/scripts/image-mirror-backfill.ts` | stop the backfill after this many products |
| `IMAGE_MIRROR_BASE_URL` | `apps/backend/src/lib/image-mirror/index.ts` | URL prefix of mirrored files (default `/static/mirror`) |
| `IMAGE_MIRROR_DIR` | `apps/backend/src/lib/image-mirror/index.ts` | directory the mirror writes to (default `static/mirror`, volume `mirror-data` in staging) |
| `IMAGE_MIRROR_SOURCE_HOSTS` | `apps/backend/src/lib/image-mirror/index.ts` | hosts the import may download supplier images from, once; unset = every supplier image is dropped |
| `JWT_SECRET` | `apps/backend/medusa-config.ts` | secret; never commit |
| `LATE_SHIPMENT_SLA_DAYS` | `apps/backend/src/lib/order-ops/late-shipment.ts` | days (1 to 30, default 5) before an accepted supplier order without shipment counts as late |
| `LEGAL_PAYMENT_METHODS` | `apps/storefront/lib/legal-content/seller.ts` | payment methods as enabled in Stripe, shown in the terms |
| `LEGAL_RETURN_ADDRESS` | `apps/backend/src/modules/notifications/templates/order-legal.ts` | return address in the withdrawal acknowledgement; falls back to the seller address |
| `LEGAL_SELLER_PHONE` | `apps/backend/src/modules/notifications/templates/order-legal.ts` | seller phone on order e-mails and legal pages |
| `LEGAL_SELLER_CITY` | `apps/storefront/lib/legal-content/seller.ts` | seller identity fallback for the legal pages, same names as the invoices (B175-02) |
| `LEGAL_SELLER_COUNTRY` | `apps/backend/src/jobs/oss-threshold-alert.ts`, `apps/storefront/lib/legal-content/seller.ts` | seller EU member state, ISO alpha-2 (OSS alert required; legal pages fallback, B175-02) |
| `LEGAL_SELLER_POSTAL_CODE` | `apps/storefront/lib/legal-content/seller.ts` | seller identity fallback for the legal pages, same names as the invoices (B175-02) |
| `LEGAL_SELLER_REGISTRATION` | `apps/storefront/lib/legal-content/seller.ts` | seller identity fallback for the legal pages, same names as the invoices (B175-02) |
| `LEGAL_SELLER_STREET` | `apps/storefront/lib/legal-content/seller.ts` | seller identity fallback for the legal pages, same names as the invoices (B175-02) |
| `LEGAL_SELLER_VAT_SCHEME` | `apps/backend/src/lib/invoicing/vat-scheme.ts` | oss_union|none; unset = undecided |
| `MAIL_ENV_LABEL` | `apps/backend/src/modules/notifications/providers/email/options.ts` | see source and go-live checklist |
| `MAIL_FROM` | `apps/backend/src/modules/notifications/providers/email/options.ts` | see source and go-live checklist |
| `MAIL_SUPPORT_CONTACT` | `apps/backend/src/modules/notifications/providers/email/options.ts` | see source and go-live checklist |
| `MAIL_TRANSPORT` | `apps/backend/src/modules/notifications/providers/email/options.ts` | see source and go-live checklist |
| `MAINTENANCE_BYPASS_IPS` | `apps/storefront/lib/maintenance.ts` | comma list of client IPs that bypass maintenance |
| `MAINTENANCE_MODE` | `apps/storefront/lib/maintenance.ts` | 1 = storefront answers 503 maintenance page |
| `MARKETING_MAIL_CATCHER_FILE` | `apps/backend/src/workflows/marketing-ops/sources.ts` | see source and go-live checklist |
| `MARKETING_SWEEP_MAX` | `apps/backend/src/workflows/marketing-ops/flows.ts` | see source and go-live checklist |
| `MEDUSA_WORKER_MODE` | `apps/backend/medusa-config.ts` | see source and go-live checklist |
| `NEXT_PUBLIC_MEDUSA_BACKEND_URL` | `apps/storefront/lib/medusa/client.ts` | see source and go-live checklist |
| `NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY` | `apps/storefront/lib/medusa/client.ts` | see source and go-live checklist |
| `NODE_ENV` | `apps/backend/src/lib/ai/index.ts` | see source and go-live checklist |
| `NOTIFY_OPERATOR_EMAIL` | `apps/backend/src/modules/notifications/container.ts` | see source and go-live checklist |
| `ORDER_LINK_SECRET` | `apps/backend/src/lib/order-link.ts` | 32+ chars; signs order-status links |
| `ORDER_LINK_SECRET_PREVIOUS` | `apps/backend/src/lib/order-link.ts` | optional; 32+ chars; verify-only old secret during rotation (B128-02) |
| `OSS_YEAR_TIMEZONE` | `apps/backend/src/jobs/oss-threshold-alert.ts` | OSS calendar-year cut, default Europe/Amsterdam |
| `OWNER_ALERT_EMAIL` | `apps/backend/src/jobs/owner-digest.ts` | see source and go-live checklist |
| `OWNER_DIGEST_EMAIL` | `apps/backend/src/jobs/owner-digest.ts` | see source and go-live checklist |
| `PAYMENT_UNRECONCILED_MINUTES` | `apps/backend/src/api/store/ac/orders/[order_ref]/status/route.ts` | see source and go-live checklist |
| `PAYMENT_WEBHOOK_DELAY_MS` | `apps/backend/medusa-config.ts` | see source and go-live checklist |
| `POST_PURCHASE_RETURN_POLICIES` | `apps/backend/src/lib/post-purchase/returns.ts` | see source and go-live checklist |
| `POST_PURCHASE_RISK_RULES` | `apps/backend/src/workflows/post-purchase/flows.ts` | see source and go-live checklist |
| `POST_PURCHASE_SCHEDULE` | `apps/backend/src/workflows/post-purchase/flows.ts` | see source and go-live checklist |
| `PRICING_COST_MAX_AGE_S` | `apps/backend/src/modules/pricing/rules.ts` | see source and go-live checklist |
| `RATE_LIMIT_PREFIX` | `apps/backend/src/lib/rate-limit/limiter.ts` | see source and go-live checklist |
| `READY_QUEUE_MAX_WAITING` | `apps/backend/src/api/ready/route.ts` | see source and go-live checklist |
| `REDIS_URL` | `apps/backend/src/api/ready/route.ts` | required in production (locking, rate limits, queues) |
| `REFUND_RECONCILE_SETTLE_MS` | `apps/backend/src/lib/post-purchase/refunds.ts` | see source and go-live checklist |
| `RESEARCH_RULES_JSON` | `apps/backend/src/lib/research/rules.ts` | see source and go-live checklist |
| `RETENTION_ORDER_EMAIL_YEARS` | `apps/backend/src/lib/retention/policy.ts` | may only lengthen the per-market fiscal retention (years) of the order e-mail before anonymisation, never shorten it |
| `SEED_SECOND_STORE` | `apps/backend/src/scripts/seed-demo.ts` | see source and go-live checklist |
| `SEED_SYNTHETIC_SUPPLIER` | `apps/backend/src/scripts/seed-demo.ts` | test only: `1` seeds the synthetic supplier (launch-rehearsal.md) |
| `SMTP_HOST` | `apps/backend/src/lib/marketing-ops/mail-boot.ts` | see source and go-live checklist |
| `SMTP_PASSWORD` | `apps/backend/src/modules/notifications/providers/email/options.ts` | secret; never commit |
| `SMTP_PORT` | `apps/backend/src/modules/notifications/providers/email/options.ts` | see source and go-live checklist |
| `SMTP_REQUIRE_TLS` | `apps/backend/src/modules/notifications/providers/email/options.ts` | see source and go-live checklist |
| `SMTP_SECURE` | `apps/backend/src/modules/notifications/providers/email/options.ts` | see source and go-live checklist |
| `SMTP_USER` | `apps/backend/src/modules/notifications/providers/email/options.ts` | see source and go-live checklist |
| `STOREFRONT_GPSR_REQUIRED` | `apps/storefront/lib/product-safety.ts` | storefront hides products without GPSR data; on by default |
| `STOREFRONT_IMAGE_HOSTS` | `apps/storefront/lib/catalogue-image.ts` | see source and go-live checklist |
| `STOREFRONT_INDEXING` | `apps/backend/src/api/store/ac/feed/route.ts` | see source and go-live checklist |
| `STOREFRONT_SITE_URL` | `apps/storefront/lib/seo.ts` | see source and go-live checklist |
| `STOREFRONT_URL` | `apps/backend/src/modules/stripe-checkout/client.ts` | see source and go-live checklist |
| `STORE_CORS` | `apps/backend/medusa-config.ts` | see source and go-live checklist |
| `STORE_READ_CACHE_TTL_MS` | `apps/backend/src/api/guards/store-read-cache.ts` | catalogue read cache TTL in ms (default 10000, max 30000, 0 = off) |
| `CUSTOMER_ACCOUNTS_ENABLED` | `apps/backend/src/api/guards/customer-accounts.ts` | exactly `true` opens customer auth and `/store/customers`; default off (guest checkout only, D-016) |
| `STRIPE_FIXTURE_API_URL` | `apps/backend/src/modules/stripe-checkout/client.ts` | see source and go-live checklist |
| `STRIPE_LIVE_SECRET_KEY` | `apps/backend/src/modules/stripe-checkout/service.ts` | live Stripe key; only used when the live gate allows it (B132-08); leave unset, secret, never commit |
| `STRIPE_LIVE_WEBHOOK_SECRET` | `apps/backend/src/modules/stripe-checkout/guard.ts` | live webhook signing secret, distinct from the test one; secret, never commit |
| `AC_ALLOW_LIVE_PAYMENTS` | `apps/backend/src/modules/stripe-checkout/guard.ts` | exactly `true` allows live keys; default unset = test mode (B115-02) |
| `AC_LIVE_PAYMENT_STORES` | `apps/backend/src/modules/stripe-checkout/guard.ts` | comma-separated store profile ids that may take live payments; unset = none |
| `STRIPE_TEST_SECRET_KEY` | `apps/backend/src/modules/stripe-checkout/client.ts` | Stripe TEST key only (sk_test_); a live key stops the backend (D-020) |
| `STRIPE_WEBHOOK_SECRET_PREVIOUS` | `apps/backend/src/modules/stripe-checkout/guard.ts` | rotation, verify-only, optional; secret |
| `STRIPE_WEBHOOK_SECRET` | `apps/backend/src/api/guards/stripe-webhook.ts` | secret; never commit |
| `SUPPLIER_COST_TOLERANCE_MINOR` | `apps/backend/src/lib/supplier-orders/money-guards.ts` | minor units a supplier cost may exceed the authorised cost (default 0) |
| `SUPPLIER_DISPATCH_COUNTRIES` | `apps/backend/src/lib/invoicing/dispatch.ts` | supplier_id=CC list; unlisted = unknown |
| `SUPPLIER_FEED_DIR` | `apps/backend/src/lib/supplier/connectors/feed-source.ts` | see source and go-live checklist |
| `BIGBUY_ENABLED` | `apps/backend/src/lib/supplier-orders/bigbuy.ts` | `1` enables the BigBuy order adapter; default off (B174-08) |
| `BIGBUY_API_BASE_URL` | `apps/backend/src/lib/supplier-orders/bigbuy.ts` | BigBuy API base URL; host must also be in `SUPPLIER_API_HOSTS` |
| `BIGBUY_API_TOKEN` | `apps/backend/src/lib/supplier-orders/bigbuy.ts` | BigBuy API token; secret, name only |
| `SUPPLIER_ORDER_ALLOW_SPLIT` | `apps/backend/src/workflows/supplier-orders/sources.ts` | see source and go-live checklist |
| `SUPPLIER_OUTAGE_ALERT_MINUTES` | `apps/backend/src/lib/supplier/outage.ts` | minutes in outage before one ops alert opens (default 30; [supplier-outage.md](supplier-outage.md)) |
| `SUPPLIER_OUTAGE_MARGIN_PCT` | `apps/backend/src/lib/supplier/outage.ts` | percent of last-known stock withheld during an outage (default 50) |
| `SUPPLIER_OUTAGE_STOCK_MODE` | `apps/backend/src/lib/supplier/outage.ts` | `margin` (default) or `unavailable` during an outage |
| `SUPPLIER_RECONCILE_SETTLE_MS` | `apps/backend/src/workflows/supplier-orders/flows.ts` | see source and go-live checklist |
| `SUPPLIER_STOCK_ALERTS_ENABLED` | `apps/backend/src/lib/stock-alerts/rules.ts` | see source and go-live checklist |
| `SUPPLIER_STOCK_ALERT_LOW_THRESHOLD` | `apps/backend/src/lib/stock-alerts/rules.ts` | see source and go-live checklist |
| `SUPPLIER_STOCK_ALERT_MAX_AGE_MINUTES` | `apps/backend/src/lib/stock-alerts/rules.ts` | see source and go-live checklist |
| `SUPPLIER_TEST_ALLOW_LOCALHOST` | `apps/backend/src/lib/supplier/http/client.ts` | see source and go-live checklist |
| `SUPPORT_ACK_TRANSPORT` | `apps/backend/src/lib/support-intake/ack.ts` | see source and go-live checklist |
| `SUPPORT_EMAIL_HASH_KEY` | `apps/backend/src/lib/support-intake/email.ts` | see source and go-live checklist |
| `SUPPORT_INTAKE_SWEEP` | `apps/backend/src/jobs/support-intake-sweep.ts` | see source and go-live checklist |
| `TRUSTED_PROXY_HOPS` | `apps/backend/src/lib/rate-limit/client-ip.ts` | 1 behind Caddy |
| `AUTH_IDENTIFIER_IP_RATE_LIMIT` | `apps/backend/.env.example` | see source and go-live checklist |
| `AUTH_IDENTIFIER_RATE_LIMIT` | `apps/backend/.env.example` | see source and go-live checklist |
| `AUTH_IP_RATE_LIMIT` | `apps/backend/.env.example` | see source and go-live checklist |
| `AUTH_MFA_ENCRYPTION_KEY` | `scripts/ops/preflight.py` | secret; never commit |
| `CATALOGUE_IMPORT_RATE_LIMIT` | `apps/backend/.env.example` | see source and go-live checklist |
| `COMMERCE_CEO_ADMIN_RATE_LIMIT` | `apps/backend/.env.example` | see source and go-live checklist |
| `COMMERCE_CEO_SCHEDULE` | `scripts/ops/preflight.py` | see source and go-live checklist |
| `CONSENT_CONFIRM_RATE_LIMIT` | `apps/backend/.env.example` | see source and go-live checklist |
| `EXCEPTIONS_ADMIN_RATE_LIMIT` | `apps/backend/.env.example` | see source and go-live checklist |
| `FINANCE_ADMIN_RATE_LIMIT` | `apps/backend/.env.example` | see source and go-live checklist |
| `GOVERNANCE_ADMIN_RATE_LIMIT` | `apps/backend/.env.example` | see source and go-live checklist |
| `LAUNCH_ADMIN_RATE_LIMIT` | `apps/backend/.env.example` | see source and go-live checklist |
| `LEGAL_DELIVERY_DAYS` | `apps/backend/.env.example` | see source and go-live checklist |
| `LEGAL_RETURN_ADDRESS` | `apps/backend/.env.example` | see source and go-live checklist |
| `LEGAL_SELLER_ADDRESS` | `apps/backend/.env.example` | see source and go-live checklist |
| `LEGAL_SELLER_CITY` | `apps/backend/.env.example` | see source and go-live checklist |
| `LEGAL_SELLER_COUNTRY` | `apps/backend/.env.example` | see source and go-live checklist |
| `LEGAL_SELLER_EMAIL` | `apps/backend/.env.example` | see source and go-live checklist |
| `LEGAL_SELLER_KEY` | `apps/backend/.env.example` | secret; never commit |
| `LEGAL_SELLER_KVK` | `apps/backend/.env.example` | see source and go-live checklist |
| `LEGAL_SELLER_NAME` | `apps/backend/.env.example` | see source and go-live checklist |
| `LEGAL_SELLER_PHONE` | `apps/backend/.env.example` | see source and go-live checklist |
| `LEGAL_SELLER_POSTAL_CODE` | `apps/backend/.env.example` | see source and go-live checklist |
| `LEGAL_SELLER_REGISTER` | `apps/backend/.env.example` | see source and go-live checklist |
| `LEGAL_SELLER_REGISTRATION` | `apps/backend/.env.example` | see source and go-live checklist |
| `LEGAL_SELLER_REPRESENTATIVE` | `apps/backend/.env.example` | see source and go-live checklist |
| `LEGAL_SELLER_STREET` | `apps/backend/.env.example` | see source and go-live checklist |
| `LEGAL_SELLER_VAT_ID` | `apps/backend/.env.example` | see source and go-live checklist |
| `LIFECYCLE_ADMIN_RATE_LIMIT` | `apps/backend/.env.example` | see source and go-live checklist |
| `LOG_HASH_SECRET` | `scripts/ops/preflight.py` | secret; never commit |
| `MARKETING_ADMIN_RATE_LIMIT` | `apps/backend/.env.example` | see source and go-live checklist |
| `MARKETING_CONSENT_HASH_KEY` | `scripts/ops/preflight.py` | secret; never commit |
| `MEASUREMENT_ADMIN_RATE_LIMIT` | `apps/backend/.env.example` | see source and go-live checklist |
| `MEDUSA_DISABLE_TELEMETRY` | `apps/backend/.env.example` | see source and go-live checklist |
| `MONITORING_ADMIN_RATE_LIMIT` | `apps/backend/.env.example` | see source and go-live checklist |
| `NEXT_TELEMETRY_DISABLED` | `apps/backend/.env.example` | see source and go-live checklist |
| `ORDER_LOCK_MAX_HOLD_SECONDS` | `scripts/ops/preflight.py` | see source and go-live checklist |
| `ORDER_OPS_ADMIN_RATE_LIMIT` | `apps/backend/.env.example` | see source and go-live checklist |
| `ORDER_OPS_DISCOVERY_WINDOW_S` | `apps/backend/.env.example` | see source and go-live checklist |
| `ORDER_OPS_FULFILMENT_MAX_DAYS` | `apps/backend/.env.example` | see source and go-live checklist |
| `ORDER_OPS_SCHEDULE` | `apps/backend/.env.example` | see source and go-live checklist |
| `ORDER_OPS_SYNC_INTERVAL_S` | `apps/backend/.env.example` | see source and go-live checklist |
| `ORDER_OPS_TRACKING_MISSING_AFTER_S` | `apps/backend/.env.example` | see source and go-live checklist |
| `OWNER_DIGEST_SCHEDULE` | `apps/backend/.env.example` | see source and go-live checklist |
| `PII_HASH_SECRET` | `scripts/ops/preflight.py` | secret; never commit |
| `POST_PURCHASE_ADMIN_RATE_LIMIT` | `apps/backend/.env.example` | see source and go-live checklist |
| `PRICING_ADMIN_RATE_LIMIT` | `apps/backend/.env.example` | see source and go-live checklist |
| `PRIVACY_ADMIN_RATE_LIMIT` | `apps/backend/.env.example` | see source and go-live checklist |
| `RATE_LIMIT_WINDOW_SECONDS` | `apps/backend/.env.example` | see source and go-live checklist |
| `RESEARCH_ADMIN_RATE_LIMIT` | `apps/backend/.env.example` | see source and go-live checklist |
| `START_EMAIL_RATE_LIMIT` | `apps/backend/src/api/store/ac/rate-limits.ts` | checkout starts per buyer e-mail per window (default 20; B135-03) |
| `START_EMAIL_RATE_WINDOW_SECONDS` | `apps/backend/src/api/store/ac/rate-limits.ts` | window of the per-e-mail start limit in seconds (default 3600; B135-03) |
| `START_IP_RATE_LIMIT` | `apps/backend/.env.example` | see source and go-live checklist |
| `START_RATE_LIMIT` | `apps/backend/.env.example` | see source and go-live checklist |
| `STATUS_RATE_LIMIT` | `apps/backend/.env.example` | see source and go-live checklist |
| `STATUS_REF_RATE_LIMIT` | `apps/backend/.env.example` | see source and go-live checklist |
| `STOREFRONT_CONFIG_RATE_LIMIT` | `apps/backend/.env.example` | see source and go-live checklist |
| `STORES_ADMIN_RATE_LIMIT` | `apps/backend/.env.example` | see source and go-live checklist |
| `STORE_CART_CREATE_RATE_LIMIT` | `apps/backend/.env.example` | see source and go-live checklist |
| `STORE_CART_WRITE_RATE_LIMIT` | `apps/backend/.env.example` | see source and go-live checklist |
| `STORE_MAX_CART_LINES` | `apps/backend/.env.example` | see source and go-live checklist |
| `STORE_PROMOTION_RATE_LIMIT` | `apps/backend/.env.example` | see source and go-live checklist |
| `STORE_READ_CACHE_MAX_BYTES` | `apps/backend/.env.example` | see source and go-live checklist |
| `STORE_READ_CACHE_MAX_ENTRIES` | `apps/backend/.env.example` | see source and go-live checklist |
| `STORE_REGISTRY_ADMIN_RATE_LIMIT` | `apps/backend/.env.example` | see source and go-live checklist |
| `SUPPLIER_ADMIN_RATE_LIMIT` | `apps/backend/.env.example` | see source and go-live checklist |
| `SUPPLIER_FEED_HOSTS` | `apps/backend/.env.example` | see source and go-live checklist |
| `SUPPLIER_ORDERS_ADMIN_RATE_LIMIT` | `apps/backend/.env.example` | see source and go-live checklist |
| `SUPPORT_ADMIN_RATE_LIMIT` | `apps/backend/.env.example` | see source and go-live checklist |
| `SUPPORT_CONTACT_EMAIL_RATE_LIMIT` | `apps/backend/.env.example` | see source and go-live checklist |
| `SUPPORT_CONTACT_IP_RATE_LIMIT` | `apps/backend/.env.example` | see source and go-live checklist |
| `SUPPORT_CONTACT_STORE_RATE_LIMIT` | `apps/backend/.env.example` | see source and go-live checklist |
| `SUPPORT_CONTACT_WINDOW_SECONDS` | `apps/backend/.env.example` | see source and go-live checklist |
| `VALIDATION_ADMIN_RATE_LIMIT` | `apps/backend/.env.example` | see source and go-live checklist |
