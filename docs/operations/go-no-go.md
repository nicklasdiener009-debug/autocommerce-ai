# Launch go/no-go consolidation (B131-01)

Status: DRAFT, generated 2026-12-12 from reviews and reports. Not a decision.
Owner: lead (part 7); decisions below belong to the owner.

Base: PR 120 head 33cb9017. Evidence class: agent-reported (review files read by grep, nothing re-run).

## Verdict: NO-GO until the items in "Owner decisions" and "Launch env" are done

No live payment, order, ad or customer message has been enabled (budget 0). Code-side blockers are not provable from review files alone; see "Open High/Medium".

## Owner decisions open
| Item | Source | Needed before |
|---|---|---|
| EU VAT / OSS cross-border treatment | reports-0915/B119-04-eu-vat-oss.md (accountant) | selling outside the seller country |
| Invoice and order-mail retention years (G4/G5) | decision G5: order e-mail kept for fiscal retention, then anonymised | go-live; accountant states years |
| Lawyer check of legal pages and terms | docs/operations/go-live-checklist.md | go-live |
| Accountant check of VAT invoices | same | go-live |

## Launch env to-do (names only, no values)
| Variable | Purpose | Where |
|---|---|---|
| ORDER_LINK_SECRET | signs order-status links, 32+ chars | go-live-checklist.md line 42 |
| LEGAL_SELLER_* (NAME, ADDRESS, EMAIL, PHONE, KVK, REGISTER, VAT_ID, ...) | legal pages and invoices | go-live-checklist.md line 56 |
| AC_ALLOW_LIVE_PAYMENTS / AC_LIVE_PAYMENT_STORES | live-Stripe gate; default blocked, set only with owner approval | reports-0915/B119-10-live-stripe-gate.md |
| STOREFRONT_INDEXING=1 | allows indexing; default off (noindex) | go-live-checklist.md line 55 |

See [go-live-checklist](go-live-checklist.md) for the full list.

## Open High/Medium
Not determinable by grep alone. 50 of 123 review files contain a High/Medium finding line that is not marked fixed/resolved on that line (heuristic; many were fixed in later rounds recorded in other files). The lead must confirm each against the fix rounds. Files: 01-AG-010-02, 02-AG-011-02, 03-AG-012-02, 04-AG-015-03a, 05, 06, 100-B115-03, 101-B115-02, 102-B115-01, 103-2c-integration, 108-B120-03, 109-B119-08, 113-B123-05, 114-B114-08, 118-B125-02, 122-B127-07, 20-AG-009-05, 21-AG-014-01-r2, 22-AG-010-04, 29-AG-014-01c, 31-AG-009-03c, 34-AG-012-03, 42-AG-015-07, 43-AG-015-05b, 44-AG-007-20, 45-AG-015-08, 49-AG-015-08d, 54-AG-016-01, 56-AG-015-22, 57-AG-015-21, 59-AG-007-21, 60-AG-008-06, 61-AG-015-23-and-AG-013-12, 62-INT-W2-B, 64-AG-015-33, 65-AG-013-16, 67-AG-010-30, 71-batch, 72-public-abuse-logs, 74-AG-010-32, 77-AG-012-06, 80-AG-015-41, 81-AG-007-23-delta, 83-AG-016-04, 85-AG-009-10, 86-AG-012-07, 90-AG-015-46, 92-B106-03, 97-B111-03, 99-B111-01.

## Still unmerged
Main is ee3726e (PR 119). About 121 `task/B1*` and `claude/*` branches exist on the remote; the 2c integration PR 120 (head 33cb9017) and the side stacks listed in the lead handover are not merged. Merge order: reports-0915/B120-02-merge-train.md. Each merge needs green CI on the exact head (D-019).

## Verdict per review
Verdict text is the first verdict line of each file in the project reviews folder (`IR-W2-*.md`), shortened.

| Review | Verdict line |
|---|---|
| IR-W2-01-AG-010-02 | Verdict: ACCEPT WITH FIXES (HIGH-1 must land before merge). |
| IR-W2-02-AG-011-02 | Verdict: ACCEPT WITH FIXES. There are no high findings. |
| IR-W2-03-AG-012-02 | - Verdict: ACCEPT WITH FIXES (one HIGH, three MEDIUM; all small) |
| IR-W2-04-AG-015-03a | Verdict: ACCEPT WITH FIXES (1 High, 3 Medium, 5 Low) |
| IR-W2-05 | Verdict: ACCEPT WITH FIXES. SHA 3342b6b (task/AG-013-02-marketing-ops), worktree clean. |
| IR-W2-06 | ## Verdict: ACCEPT WITH FIXES |
| IR-W2-07 | Verdict: ACCEPT WITH FIXES |
| IR-W2-08 | (no verdict line; see file) |
| IR-W2-09 | Verdict: ACCEPT (two LOW notes) |
| IR-W2-10 | Verdict: ACCEPT WITH FIXES (LOW only). SHA 6df018a14bbc1afe3ff7e933aad1d5f84f2a756d |
| IR-W2-100-B115-03 | Verdict: ACCEPT WITH FIXES (one doc fix, M-1; no code change required for the race fix). |
| IR-W2-101-B115-02 | ## Verdict: ACCEPT WITH FIXES (keep live OFF until fixed; nothing is live today) |
| IR-W2-102-B115-01 | ## Verdict: ACCEPT WITH FIXES (0 High, 2 Medium, 4 Low). No Highs, so nothing pushed on the branch. |
| IR-W2-103-2c-integration | ## Verdict: ACCEPT WITH FIXES (one High, fix before the 2c PR merges) |
| IR-W2-104-B118-01 | Verdict: ACCEPT (no High/Medium; two Lows, optional). |
| IR-W2-105-admin-auth | (no verdict line; see file) |
| IR-W2-106-B114-02 | ## Verdict: ACCEPT (one Low, optional) |
| IR-W2-107-AG-015-42-B115-05 | ## Verdict: ACCEPT both. 0 High, 0 Medium, 3 Low. |
| IR-W2-108-B120-03 | Verdict: ACCEPT WITH 1 MEDIUM (no High). Safe to side-merge; Medium can be a small follow-up. |
| IR-W2-109-B119-08 | ## Verdict: ACCEPT with 1 Medium (fix round to original worker) + 3 Low |
| IR-W2-11 | Verdict: ACCEPT WITH FIXES (format gate must be fixed before merge; no security blocker found) |
| IR-W2-110-B122-05b | Verdict: ACCEPT (0 Critical, 0 High, 0 Medium, 3 Low, 2 Info). No fix round needed. |
| IR-W2-111-B119-08-fix | ## Verdict: ACCEPT, no High/Medium. M1 fixed, no regression found. |
| IR-W2-112-B122-13 | Verdict: ACCEPT (0 High, 0 Medium, 2 Low, 1 Info). IR-W2-108 M1 and L1 are fixed. L2/L3 (test hygien |
| IR-W2-113-B123-05 | ## Verdict: CHANGES REQUIRED (1 Medium, 1 Medium merge blocker, 1 Low) |
| IR-W2-114-B114-08 | VERDICT: ACCEPT WITH FOLLOW-UP. There are no Highs. One Medium: the race is narrowed but not closed, |
| IR-W2-115-B124-07 | Verdict: ACCEPT with one Medium, fixed in this session on stacked branch task/B126-07-fiscal-10y 1f8 |
| IR-W2-116-B125-08 | ## Verdict: ACCEPT (0 High, 0 Medium; L1 carried, 2 Info) |
| IR-W2-117-B121-06 | ## Verdict: ACCEPT (0 High, 0 Medium, 0 Low; 1 Info) |
| IR-W2-118-B125-02 | Verdict: ACCEPT, 0 High, 1 Medium (outside the diff, same goal), 4 Low. Extra regression tests pushe |
| IR-W2-119-B125-07 | ## Verdict: ACCEPT (0 Critical, 0 High, 0 Medium, 4 Low, 2 Info) |
| IR-W2-12 | Verdict: ACCEPT (two LOW notes, no blocking findings) |
| IR-W2-120-security-batch | (no verdict line; see file) |
| IR-W2-121-B128-02 | ## Verdict: ACCEPT (0 Critical, 0 High, 0 Medium, 2 Low, 2 Info) |
| IR-W2-122-B127-07 | ## Verdict: ACCEPT WITH FIXES (1 Medium, 4 Low). No High. |
| IR-W2-123-B127-03 | ## Verdict: ACCEPT (0 Critical, 0 High, 0 Medium, 4 Low, 3 Info) |
| IR-W2-13 | Verdict: ACCEPT (two LOW notes, no fix required before merge) |
| IR-W2-14 | Verdict: ACCEPT WITH FIXES (fixes are LOW, may be follow-ups) |
| IR-W2-15 | Verdict: ACCEPT. SHA 1079ad94f19d62c7d3bf781e151ff412590ea8dc (base 4076b02). Worktree clean. |
| IR-W2-16-AG-012-02-r2 | - Verdict: ACCEPT WITH FIXES. Every prior HIGH and MEDIUM is fixed or correctly recorded as a known  |
| IR-W2-17-F01 | ## Verdict: ACCEPT WITH FIXES (non-blocking) |
| IR-W2-18-AG-015-05 | ## Verdict: ACCEPT WITH FIXES |
| IR-W2-19-AG-013-02c | Verdict: ACCEPT WITH FIXES |
| IR-W2-20-AG-009-05 | ## Verdict: ACCEPT WITH FIXES |
| IR-W2-21-AG-014-01-r2 | Verdict: ACCEPT WITH FIXES (one LOW test-strength note; no blocker). Static review only: nothing was |
| IR-W2-22-AG-010-04 | VERDICT: PASS WITH FINDINGS (no blocker; one high operational finding). Nothing run through the repo |
| IR-W2-23-AG-005-F3b | VERDICT: ACCEPT WITH FIXES (both fixes minor, non-blocking) |
| IR-W2-24-AG-009-02c | ## VERDICT: PASS WITH FINDINGS (static). Merge is blocked on F1, which needs a lead decision. Gate i |
| IR-W2-25-AG-009-04-r2 | ## Verdict: ACCEPT WITH FIXES (one MEDIUM, which must be fixed before any live SMTP transport) |
| IR-W2-26-AG-012-02d | (no verdict line; see file) |
| IR-W2-27-AG-010-04-r4 | ## Verdict: PASS WITH FINDINGS (no blocker; fix M1 and M2 before merge, or record an owner/lead deci |
| IR-W2-28-AG-013-03 | ## Verdict: PASS (static). No Critical, High or Medium findings. |
| IR-W2-29-AG-014-01c | VERDICT: PASS WITH FINDINGS (static only; nothing run) |
| IR-W2-30-AG-014-02-AG-013-04 | (no verdict line; see file) |
| IR-W2-31-AG-009-03c | (no verdict line; see file) |
| IR-W2-32-INT-W2-A | ## VERDICT: PASS (static), with low findings. Gate commands NOT RUN by this reviewer. |
| IR-W2-33-AG-007-17 | ## Verdict: ACCEPT (Low follow-ups only) |
| IR-W2-34-AG-012-03 | ## Verdict: ACCEPT WITH FIXES |
| IR-W2-35-AG-007-19 | ## Verdict: ACCEPT WITH FIXES (no High/Medium; fixes 1-3 are small and may go in this PR or a follow |
| IR-W2-36-AG-009-06 | ## Verdict: ACCEPT WITH FIXES (no High/Medium; fix 1 recommended before merge, others follow-up) |
| IR-W2-37-AG-010-11 | Reviewed sha: 4bd48989. Verdict: ACCEPT WITH FIXES. |
| IR-W2-38-AG-008-05b | Reviewed sha: aff73f74. Verdict: ACCEPT WITH FIXES. |
| IR-W2-39-AG-005-F4 | Reviewed sha: 1d423de0. Verdict: ACCEPT WITH FIXES. |
| IR-W2-40-AG-013-05 | Verdict: ACCEPT |
| IR-W2-41-AG-006-i18n-2 | Verdict: ACCEPT |
| IR-W2-42-AG-015-07 | Verdict: ACCEPT WITH FIXES (one Medium) |
| IR-W2-43-AG-015-05b | Verdict: ACCEPT WITH FIXES (one Medium) |
| IR-W2-44-AG-007-20 | Verdict: ACCEPT WITH FIXES. The money logic is correct for what it claims. Before merge, the owner o |
| IR-W2-45-AG-015-08 | ## Verdict: ACCEPT WITH FIXES |
| IR-W2-46-AG-007-20b | Verdict: ACCEPT WITH FIXES |
| IR-W2-47-contract-v1-6 | Verdict: ACCEPT WITH FIXES (small wording fixes, no contradiction of frozen content). |
| IR-W2-48-AG-010-14 | Verdict: ACCEPT WITH FIXES |
| IR-W2-49-AG-015-08d | Verdict: APPROVE WITH FIXES (no blocker; one Medium product-behaviour decision, two Low). |
| IR-W2-50-AG-015-14 | (no verdict line; see file) |
| IR-W2-51-AG-015-12 | ## Verdict: ACCEPT WITH FIXES |
| IR-W2-52-AG-013-08 | ## Verdict: ACCEPT with 3 low/medium follow-ups (no blocker) |
| IR-W2-53-AG-011-05 | ## Verdict: APPROVE WITH CHANGES (no blocker for code safety; 2 medium items to fix or decide before |
| IR-W2-54-AG-016-01 | (no verdict line; see file) |
| IR-W2-55-AG-015-09 | ## Verdict: APPROVE WITH FINDINGS (no blocker; fix M1 or accept it explicitly before merge) |
| IR-W2-56-AG-015-22 | VERDICT: ACCEPT WITH FIXES |
| IR-W2-57-AG-015-21 | ## Verdict: ACCEPT WITH FIXES |
| IR-W2-58-AG-015-20-and-v1-7 | (no verdict line; see file) |
| IR-W2-59-AG-007-21 | ## Verdict: ACCEPT WITH FIXES |
| IR-W2-60-AG-008-06 | ## Verdict: ACCEPT WITH FIXES |
| IR-W2-61-AG-015-23-and-AG-013-12 | Verdicts: (A) ACCEPT WITH FIXES (fix 1, 2 before relying on dedupe; rest optional). (B) ACCEPT WITH  |
| IR-W2-62-INT-W2-B | ## Verdict: ACCEPT WITH FIXES |
| IR-W2-63-AG-015-32 | Verdict: ACCEPT WITH FIXES (no blocker; 2 medium fixes before merge, rest low). Nothing was run (no  |
| IR-W2-64-AG-015-33 | ## Verdict: ACCEPT WITH FIXES |
| IR-W2-65-AG-013-16 | Verdict: ACCEPT WITH FIXES (no blocker; no cross-store, draft or write leak found). |
| IR-W2-66-AG-015-27-route-authz | Branch task/AG-015-27-route-authz-gaps @8db148a vs a8febca. Reviewer: subagent, read-only. Verdict:  |
| IR-W2-67-AG-010-30 | Verdict: ACCEPT (no blocker; no rule found that reduces escalation; label rules do not override safe |
| IR-W2-68-AG-009-08 | Verdict: ACCEPT. No blocking or medium findings. Evidence: 114/114 finance unit tests passed (src/li |
| IR-W2-69-batch-tests-storefront | (no verdict line; see file) |
| IR-W2-70-self-service | (no verdict line; see file) |
| IR-W2-71-batch | (no verdict line; see file) |
| IR-W2-72-public-abuse-logs | (no verdict line; see file) |
| IR-W2-73-AG-007-22 | Verdict: ACCEPT with minor follow-ups (no blocker). src/lib/launch unit tests: 6 suites / 115 tests  |
| IR-W2-74-AG-010-32 | Verdict: ACCEPT. No blocker. No rule was found that reduces escalation, and the label rules do not o |
| IR-W2-75-AG-015-34 | Verdict: APPROVE (no blockers), 3 minor notes. |
| IR-W2-76-AG-016-02 | - Verdict: ACCEPT. Every IR-W2-70 finding in scope is fixed. No new High or Medium findings. |
| IR-W2-77-AG-012-06 | Verdict: ACCEPT. No blockers. Fix M1 and M2 before go-live. |
| IR-W2-78-admin-screens | (no verdict line; see file) |
| IR-W2-79-batch | (no verdict line; see file) |
| IR-W2-80-AG-015-41 | ## Verdict: ACCEPT WITH FIXES |
| IR-W2-81-AG-007-23-delta | Verdict: ACCEPT WITH FIXES (no blocker, no security defect; 1 medium, 3 low) |
| IR-W2-82-AG-013-20 | Verdict: ACCEPT WITH FIXES (no real-send path added; 0 HIGH) |
| IR-W2-83-AG-016-04 | Verdict: REJECT until H1 is fixed |
| IR-W2-84-AG-015-49 | Verdict: ACCEPT WITH FIXES |
| IR-W2-85-AG-009-10 | ## Verdict: ACCEPT WITH FIXES |
| IR-W2-86-AG-012-07 | Verdict: ACCEPT WITH FIXES. No blocker in the new code. Fix M1 and M2 before merging. Fix the Lows,  |
| IR-W2-87-AG-015-48 | Verdict: ACCEPT WITH FIXES (no blocker; both fixes are Low). |
| IR-W2-88-AG-009-10-delta | ## Verdict: ACCEPT WITH FIXES (M1-M3, L1-L3 of IR-W2-85 closed; two Lows below, none blocking) |
| IR-W2-89-AG-016-04-delta | Verdict: ACCEPT WITH FIXES (H1 closed; only low items open, none blocking) |
| IR-W2-90-AG-015-46 | Verdict: ACCEPT WITH FIXES. There are no High findings. I found no cross-store leak and no caching o |
| IR-W2-91-AG-010-36 | Verdict: ACCEPT WITH FIXES (fixes done). No High or Medium findings. The two Low fixes are on task/B |
| IR-W2-92-B106-03 | Verdict: ACCEPT (diff merge-ready to 2c as is). No High. One Medium found next to the diff (pre-exis |
| IR-W2-93-B106-09 | Verdict: ACCEPT (no data-loss finding). 2 Low notes (guard, test gap). |
| IR-W2-94-B105-08 | Verdict: ACCEPT (2 Low, 1 note). Contract 4.7.1 edit: recommend lead ACCEPTS. Review is diff-only; t |
| IR-W2-96-B106-05 | Verdict: ACCEPT. 0 High, 0 Medium, 2 Low, 2 Info. No fix commit (brief: fix Highs/Mediums only). |
| IR-W2-97-B111-03 | VERDICT: ACCEPT. There are no High findings. Two Mediums should be fixed or tracked, and the rest ar |
| IR-W2-97-public-routes | (no verdict line; see file) |
| IR-W2-98-B111-09 | Verdict: ACCEPT. No blocking, no Medium findings. |
| IR-W2-99-B111-01 | ## Verdict: ACCEPT WITH FIXES (2 Medium, 4 Low; no High) |
