# REVISION REQUIRED — T-000-01, revision 1 (CEO-000 → AG-000-01)

Status: record
Owner: CEO

Findings confirmed by the CEO by reproduction (reviewer AG-000-02, haiku, plus CEO inspection):
1. MAJOR (spec 7): an id that is a list or dict crashes with TypeError traceback, exit 1. Input: [{"id":["a"],"status":"VERIFIED"}]. Required: ValueError → one-line stderr, exit 2.
2. MINOR (spec 7): deeply nested JSON (100000 '[') raises RecursionError traceback, exit 1. Required: exit 2, one line.
3. MINOR (spec 1/6): ids must be str. Reject a missing id or a non-str id with ValueError that names the item index (e.g. "item at index 3 has missing or non-string id"). This also removes false duplicates like 1 vs true.
4. MINOR (spec 6): non-dict items must give a ValueError naming the index.
5. Tests: add tests for 1–4, non-string status values (None, 5), non-list top level, wrong argument count, running the script as a subprocess for the success path (exit 0 + full JSON equal to compute()), and that IN PROGRESS / WAITING FOR DEPENDENCY / REVISION REQUIRED are not counted as implemented. Use TemporaryDirectory/addCleanup for temp files.
6. Remove nothing yourself; the CEO will exclude __pycache__ when committing.
Keep the same two files only. Finish with the 13-section report.

## Change log
- 2026-11-26 Migrated into repository docs/org (PROMPT-001, T-001-01); paths updated; no rule changed.
