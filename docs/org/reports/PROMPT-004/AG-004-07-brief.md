# Agent brief: AG-004-07 (Independent security review, read-only)

Status: authoritative
Owner: CEO

Prompt: PROMPT-004 Part 12 · Model: strongest available · Permission: R0 read-only (no code changes, no pushes) · Rules: [AG-004-00](AG-004-00-common-rules.md)

Review every PROMPT-004 supplier PR (and the merged result) for: supplier credentials and secret exposure, API authentication, SSRF (allow-lists, DNS and IP checks, redirects), malformed feed data, CSV formula injection in outputs, JSON parser abuse (size, depth), file size limits, timeouts, retry storms, supplier rate limits, import concurrency and locks, admin authorisation (401/403 paths, nothing under `/store`), logging, provenance integrity, remote images (no downloads), untrusted product content (HTML, scripts, prompt-like text kept as inert data). Classify Critical / High / Medium / Low with file:line, a failure scenario and a fix. Write `docs/org/reports/PROMPT-004/security-review.md` and post the summary to the CEO thread. Re-review fixes. Acceptance needs no open Critical or High; Medium needs a fix or owner acceptance.
