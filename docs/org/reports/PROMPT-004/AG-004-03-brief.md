# Agent brief: AG-004-03 (Backend: supplier registry and connectors)

Status: authoritative
Owner: CEO

Prompt: PROMPT-004 Parts 3, 5.5 · Model: deeper reasoning for the HTTP client and SSRF guard, standard for the rest · Permission: C1 in a thread · Rules: [AG-004-00](AG-004-00-common-rules.md)

## Objective
The supplier registry and the connector layer of the contract (sections 3 and 5): the module `supplier`, the safe HTTP client, the CSV, JSON and generic REST connectors, connection validation, a synthetic example adapter and a controlled test supplier server. Checklist rows S-01..S-12.

## Task
1. Module `supplier` (`src/modules/supplier/`): model per contract section 3, strict zod schemas for create and update, service methods `getSupplier`, `listSuppliers`, `createSupplier`, `updateSupplier`, `setStatus`, `recordSyncAttempt(supplierId, domain, {attempted_at, succeeded, health})`, and `secretStatus(config)` (which `*_ref` names are set; never values). Migration. Register it in `medusa-config.ts`.
2. Secrets resolver: reads `process.env[ref]` only for names matching `SECRET_REF`; missing → `ConnectorError("auth_secret_missing")`. Never stored, logged or returned.
3. Safe HTTP client (`src/lib/supplier/http/`, contract 5.1): allow-lists, DNS resolution with private/reserved IP rejection and IP pinning, same-host redirects only, connect and total timeouts, streamed size cap, retry policy with jitter and `Retry-After`, per-supplier token bucket, JSON depth limit, no sensitive logging. Uses Node built-ins only (no new HTTP dependency).
4. Connectors (`src/lib/supplier/connectors/`): `csv_feed`, `json_feed`, `rest_api` implementing the capability interfaces of `contract.ts`, feed sources `upload`, `file` (inside `SUPPLIER_FEED_DIR`, traversal and symlink safe) and `https`. Pagination types `none`, `page`, `offset`, `cursor`, `link` with `max_pages` and `max_items`. A connector factory `connectorFor(config)`.
5. Generic `RecordMapper` driven by `MappingConfig` (field paths and columns to canonical fields). It produces canonical candidates; validation and normalisation of values is AG-004-04's code: call its exported functions once merged, until then keep the mapper's output raw strings in the canonical shape and mark it in your report. Coordinate through the CEO thread.
6. Example adapter `src/lib/supplier/connectors/examples/` (synthetic "acme-test" supplier) and the controlled test server `apps/backend/integration-tests/fixtures/supplier-server.ts` (localhost; switchable modes: ok, 401, 429 with Retry-After, slow, 500, malformed JSON, wrong shape, empty, partial pages, redirect to another host, oversized body). Synthetic CSV and JSON feeds in `apps/backend/src/scripts/supplier-samples/`.
7. Docs: a "Writing a connector" section in a new `docs/architecture/supplier-connectors.md` (contract for adapter authors, with the example).
8. Tests: every connector case in contract section 15 and PROMPT-004 11.1, SSRF (private IPs, IPv6 ULA and mapped, metadata IP, DNS rebinding simulation), redirects, size limits, secret never appears in logs or errors.

## Allowed paths
`apps/backend/src/modules/supplier/**`, `apps/backend/src/lib/supplier/http/**`, `apps/backend/src/lib/supplier/connectors/**`, `apps/backend/src/scripts/supplier-samples/**`, `apps/backend/integration-tests/fixtures/supplier-server.ts`, `apps/backend/integration-tests/http/supplier-connectors.spec.ts`, `docs/architecture/supplier-connectors.md`, one entry in `medusa-config.ts`, variables in `.env.example`.
