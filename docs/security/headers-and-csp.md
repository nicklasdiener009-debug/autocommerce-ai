# Security headers and CSP tests

Status: current (B182-05)
Owner: security

Covered by `apps/storefront/__tests__/security-headers.test.ts` (run `pnpm --filter storefront exec vitest run __tests__/security-headers.test.ts`).

| Control | Rule | Source |
|---|---|---|
| HSTS | max-age >= 1 year, no includeSubDomains, no preload (B130-02) | `HSTS` in `next.config.ts` |
| CSP | enforced CSP present (frame-ancestors, base-uri, form-action); neither it nor the report-only CSP has `unsafe-eval` or wildcard script sources | `securityHeaders` |
| Other headers | nosniff, X-Frame-Options DENY, Referrer-Policy | `securityHeaders` |
| Cookies | HttpOnly, SameSite lax, Secure in production | `baseCookieOptions` |
| CORS | `STORE_CORS`/`ADMIN_CORS`/`AUTH_CORS` examples list explicit origins, never `*` (credentials are used) | `.env.example`, staging example |

Not covered: live response headers of the deployed backend and Caddy (needs a running stack); the report-only CSP still allows `'unsafe-inline'` until nonces exist.
