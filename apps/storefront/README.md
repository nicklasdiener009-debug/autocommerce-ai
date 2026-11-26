# @autocommerce/storefront

The Next.js storefront (ADR-0001) for the PROMPT-002 demo store: Dutch and German shopping journey on the Medusa Store API with guest checkout and Stripe-hosted Checkout (test mode only). Contract: [first-shopping-journey.md](../../docs/architecture/first-shopping-journey.md).

| Path                | Content                                                                        |
| ------------------- | ------------------------------------------------------------------------------ |
| `app/(chooser)`     | `/` market chooser (own root layout, no redirect)                              |
| `app/[locale]`      | catalogue, product, cart, checkout, return, cancelled, order, not-found, error |
| `app/switch-market` | form POST target for the chooser and language switcher (303, full page load)   |
| `components/`       | presentational components (CSS modules, no UI framework)                       |
| `i18n/`             | typed `nl` and `de` dictionaries, locale helpers                               |
| `lib/`              | Store API client (server only), view models, server actions, cookies           |
| `__tests__/`        | Vitest unit and render tests with fixtures                                     |

Setup and commands: [docs/engineering/local-development.md](../../docs/engineering/local-development.md).
