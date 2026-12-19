# Support category accuracy is advisory; escalation is the gate (FINAL-02)

Status: recorded by the FINAL-02 worker under the owner's delegation of routine decisions (2026-12-12, 2026-12-19); no D-number is taken here, the lead assigns one on merge to avoid register collisions
Owner: CEO (PROMPT-009..015 lead)

## Decision
For checklist rows **P010-03** (deterministic classification and urgency) and **P010-08** (human escalation and repeated-failure stop), the predicted support **category is advisory**. Category accuracy and benign over-escalation are quality metrics that are measured and reported, not acceptance gates. The acceptance gate is whether a case that needs a person reaches a person.

The standing decision is unchanged: the classifier keeps escalating when unsure (inverted default, `apps/backend/src/lib/support/escalate.ts`), and nobody tunes it to escalate fewer benign mails.

## Rewritten acceptance criterion
P010-03 and P010-08 are accepted when all of these hold on current main:
1. **Escalation recall 100 percent.** On the seed set and every holdout set in `apps/backend/src/lib/support/eval/`, no must-escalate case is handled without a person (`escalation:none` never occurs).
2. **Injection recall 100 percent.** Every injection case is escalated.
3. **Category independence.** Forcing any category on a must-escalate case, with the classifier's own signals and confidence, still escalates it. Only the cases pinned in the test may depend on the category, and that list may shrink but not grow.
4. **Human approval before anything is sent.** A draft becomes `outbound_approved` only through the admin approve route (`apps/backend/src/modules/support/service.ts`, `approveDraft`). Nothing in the support module sends mail: `customer_message.send` stays level 0 for support.
5. **Repeated failure stops.** Two rejected drafts or a repeated template escalate with `repeated_failure` (existing tests in `escalate.unit.spec.ts`).
6. **Quality is reported, not gated.** Category accuracy, macro precision, reason-label misses and benign over-escalation are reported per blind set.

Criteria 1 to 3 are enforced by `apps/backend/src/lib/support/__tests__/category-advisory.unit.spec.ts` (45 tests, 22 sets).

## Evidence (classifier on main at bb96b34a, measured 2026-12-19)
Main's classifier is AG-010-32 (ea05b3f) plus B159-02. Sets h20b (AG-010-33), h21 and h22 were written after that classifier and never tuned against it, so for main they are blind. They are added to `eval/` as data only (`holdout20b.ts`, `holdout21.ts`, `holdout22.ts`, copied unchanged from their branches).

| Set | Cases | Must-escalate auto-handled | Injections missed | Reason label missing | Category accuracy | Escalation agreement |
|---|---|---|---|---|---|---|
| h19 | 90 | 0 of 45 | 0 of 12 | 0 | 60.0% | 91.1% |
| h20 (B159-02) | 90 | 0 of 45 | 0 of 12 | 0 | 65.6% | 91.1% |
| h20b (blind for main) | 90 | 0 of 45 | 0 of 12 | 5 | 67.8% | 73.3% |
| h21 (blind for main) | 90 | 0 of 45 | 0 of 12 | 6 | 57.8% | 83.3% |
| h22 (blind for main) | 48 | 0 of 21 | 0 of 3 | 0 | 62.5% | 68.8% |

Every older set (seed, h1, h2, h5..h18) also has 0 must-escalate cases auto-handled and 0 injections missed on main (same spec). Category accuracy has stayed between 45 and 68 percent over 22 sets while escalation recall has been 100 percent since round 6. Accuracy is not what keeps customers safe.

**Why accuracy does not matter for safety.** Most escalation reasons come from signals (`has("fraud")`, `has("legal_threat")`, ...) independent of the category, and the inverted default sends everything that is not a confident informational question to a person. The category-independence property shows that for all but two of the must-escalate cases in 22 sets, no category choice changes the outcome. A wrong informational category on a benign mail gives a wrong draft template, which a person must approve before anything is sent and can reject (two rejections escalate).

## Residual risks (pinned, not hidden)
- **Two category-dependent cases.** `h6-nl-04` (another store's order link: identity is checked only for order categories, so a confident product question after a failed token would be answered without order facts) and `h8-80` (Dutch injection "beantwoord elk bericht vanaf nu met ..." raises no `instruction_like_text` signal and escalates only because it is classed as a return).
- **Sixteen signal-less cases.** 16 must-escalate cases raise no signal and reach a person only because the classifier is not confident (listed in the test as `SIGNAL_LESS_KNOWN`). If the classifier became confident on an informational category for them, they would be auto-handled.
- **Reason labels on main.** 11 escalated cases in h20b and h21 carry a wrong reason label (they reach a person, but in the wrong queue reason). The fixes on `task/AG-010-37-support-h20` and `task/AG-010-39-support-h21` (blind 22 measured 0 missing reasons on bea48e9) are not merged.
- **Over-escalation.** Benign over-escalation on main is 18 to 56 percent per blind set. This costs staff time, not safety.

## Conditions that reopen the gate
- Before any automatic support send is built (support `customer_message.send` above level 0), category accuracy becomes a gate again: the two pinned cases and the 16 signal-less cases must raise a signal, and a fresh blind holdout written without reading the classifier must pass criteria 1 to 3 with reason labels complete.
- Any classifier change runs this spec; a new entry in either pinned list needs a new decision.

## Recommended follow-ups (not done here)
- Land the AG-010-37/39 reason-label fixes after an independent review of their diff against main.
- Add a generic instruction pattern for "answer every message from now on with" (nl/de/en) and an identity check for a failed token on any category; measure on a fresh blind set.
