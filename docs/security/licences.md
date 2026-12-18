# Production dependency licences and supply chain (B131-05)

Status: DRAFT, generated 2026-12-12 from `pnpm-lock.yaml` at PR 120 head (33cb9017) and the installed `node_modules`. Not legal advice.
Owner: lead (part 7); exceptions below need the owner.

## Method
Production closure = every importer's `dependencies` and `optionalDependencies` in `pnpm-lock.yaml`, followed through `snapshots` (devDependencies excluded). 1050 package versions (967 names). The licence and install-script fields were read from each package's own `package.json` in the pnpm store layout. `pnpm licenses list` could not run (store index mismatch). No upgrades were made.

## Summary
| Licence | Versions |
|---|---|
| MIT (incl. MIT-0, MIT OR CC0) | 788 |
| Apache-2.0 (incl. AND MIT, dual) | 91 |
| ISC | 34 |
| BSD-2/3-Clause, 0BSD, BlueOak-1.0.0 | 32 |
| MPL-2.0 | 3 (dompurify, lightningcss) plus 1 dual (MPL-2.0 OR Apache-2.0) |
| LGPL-3.0-or-later | 2 |
| CC-BY-4.0 | 1 |
| SEE LICENSE IN LICENSE (proprietary) | 3 |
| Not readable (platform binaries of other OSes not installed, a few packages without a licence field) | 96 |

## Exceptions that need a decision
1. **Medusa Enterprise Edition packages are in the production closure (HIGH, owner).** `@medusajs/audit`, `@medusajs/rbac` and `@medusajs/auth-oidc` 2.23.1 carry the "Medusa Enterprise Edition License": proprietary, usable only under a separate commercial agreement. They arrive as dependencies of `@medusajs/medusa@2.23.1` (we do not import them; `medusa-config.ts` does not mention them). D-017 says never set a licence key or enable Enterprise features, which keeps them dormant, but the files are installed and shipped in images. Question for the owner and a lawyer: is shipping the dormant packages acceptable, or must Medusa be pinned below 2.19 as the D-017 spike suggested (which the lockfile does not do)? Until decided: no licence key, no feature flags for these modules.
2. **LGPL-3.0-or-later: `@img/sharp-libvips-linux-x64` and `-linuxmusl-x64` (Medium, notice).** Prebuilt libvips used by sharp (image pipeline). Dynamically loaded, not modified. Keep the licence text in the image and do not statically link or patch it.
3. **MPL-2.0 (Low).** `dompurify` (dual MPL-2.0 OR Apache-2.0, choose Apache-2.0), `lightningcss*` (build-time). File-level copyleft only, unmodified use is fine.
4. **CC-BY-4.0: `caniuse-lite` (Low).** Data only; attribution is kept in the package.

## Install scripts
Packages with `preinstall`/`install`/`postinstall` in the production closure: `@medusajs/telemetry`, `@swc/core`, `msgpackr-extract`, `protobufjs`. `pnpm-workspace.yaml` allows builds only for `@medusajs/telemetry`, `@swc/core`, `esbuild`, `sharp`, so `msgpackr-extract` and `protobufjs` scripts are blocked by pnpm 10 (both have JS fallbacks; protobufjs' script only checks versions). `@medusajs/telemetry` phones home: confirm `MEDUSA_DISABLE_TELEMETRY=1` in deployment env (not verified here).

## Typosquat check
Names within edit distance 1 of another production name: `@otplib/hotp`/`totp`, `@types/ms`/`qs`, `jwa`/`jws`, `ms`/`qs`, `safe-buffer`/`safer-buffer`. All are well-known legitimate packages; nothing suspicious. No names with unusual scopes.

## Not covered
Copyleft in dev-only tools (excluded by design), transitive licences for the 96 unreadable entries (platform binaries of other OSes: `@img/*`, `@next/swc-*`, `@rolldown/*`, `@swc/*`, `@tailwindcss/oxide-*`, `@msgpackr-extract/*`; they inherit their parent's licence), `connect-dynamodb` (MIT per its LICENSE file, no field in package.json). Re-run after any dependency change.

## Enterprise modules: guard and decisions (B133-07, lead 23:56Z)
- The EE packages (`@medusajs/audit`, `@medusajs/rbac`, `@medusajs/auth-oidc`) are present in the install closure but dormant: `medusa-config.ts` never resolves them, and `apps/backend/src/__tests__/licence-guard.unit.spec.ts` fails if it ever does (D-017). No licence key is set.
- Status: accepted by the lead as dormant; the owner and a lawyer still confirm that shipping the unused packages is acceptable.
- LGPL libvips via sharp: dynamically loaded and unmodified; accepted. Keep the licence text in the image.
