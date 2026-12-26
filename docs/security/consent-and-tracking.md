# Consent and tracking: what is loaded

Status: current (B184-04, self-checked, not legal advice)
Owner: CEO (legal)

## Storefront (no consent banner needed today)
- No analytics, advertising or third-party script, pixel, font or tag is loaded. The only `<script>` tags are inline JSON-LD data (`application/ld+json`, no `src`).
- Cookies are first-party and strictly necessary, set server-side only: cart, order references, locale (`apps/storefront/lib/cookies.ts`).
- The CSP report-only policy allows scripts and connections only from `'self'`.
- Adding any tracker needs a consent gate first; `apps/storefront/__tests__/consent-tracking.test.ts` fails if a known tracker, `next/script`, a script `src` or a hand-set cookie appears.

## Marketing e-mail consent (backend, already tested)
- Double opt-in: signup stores `pending`, only the matching unexpired token (48 h) makes it `confirmed`; orders and transactional steps never count as consent (`lib/marketing-ops/consent.ts`, `consent.unit.spec.ts`).
- Stored as append-only records keyed by an HMAC of the address; the newest record wins.
- Withdrawal (unsubscribe link, admin) is always allowed and idempotent (`api/ac/unsubscribe`).
- The mailer re-checks suppression and confirmed consent right before each send; pending, withdrawn or missing consent blocks (`sendEligibility`, `workflows/marketing-ops/flows.ts`).

## Not covered
Live behaviour in a browser, and the real mail provider (mail is simulated until configured).
