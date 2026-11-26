# Verification, revision and the completion gate

Status: authoritative
Owner: CEO

## Review of a submitted task
1. Checklist item -> WAITING FOR REVIEW.
2. CEO inspects real files/diff; runs tests itself.
3. Checks every acceptance criterion; records pass/fail per criterion in review notes.
4. Important or critical work: independent reviewer (different agent; different model where practical). Reviewer findings are hypotheses until the CEO reproduces them with a test or code reading.
5. Any failure -> REVISION REQUIRED with numbered corrections sent to the implementer.
6. Re-verify after revision. VERIFIED only when all criteria pass.
7. Two failed revisions -> change approach/agent/model or escalate.
Agreement between two models is not proof. Tests and inspection are.

## CEO held-out acceptance tests
For implementation tasks the CEO may keep acceptance tests the implementer does not see, derived only from the written spec. A failure there is a spec-compliance defect returned for revision with the failing case described (not the test file).

## Prompt completion gate
Verdicts: READY FOR NEXT PROMPT · READY WITH DISCLOSED EXCEPTIONS · NOT READY · OWNER DECISION REQUIRED.
Check: all mandatory items VERIFIED or justified NOT APPLICABLE; deliverables exist; tests pass; significant findings resolved; no critical blocker; docs updated; next prompt's dependencies met; stable state. The verdict and its reasons go into the final report and the checklist `meta.gate`.

## Publishing the final report (automatic, owner rule 2026-11-26)
As soon as the final report is written, in the same turn and without being asked, the CEO:
1. Puts it on the prompt's checklist page by setting `meta.report_path`, `meta.report_summary` (verdict plus 1–2 lines) and `meta.report_md` (the full text), so the page shows the summary, the text and a Copy button.
2. Attaches the file to the owner's message as a copy in /mnt/project-files/.
3. Refreshes all of these whenever the report gets an addendum.

## Change log
- 2026-11-26 Migrated into repository docs/org (PROMPT-001, T-001-01); paths updated; no rule changed.
- 2026-11-26 CEO: automatic publishing of the final report to the checklist and the owner (owner request).
