# Completion report — AG-000-01 (verbatim from Claude Code CLI)

Status: record
Owner: CEO

Usage reported by CLI: model claude-sonnet-5-5, cost USD 0.1819 (list basis), duration 42098 ms, turns 9, output tokens 7373, cache-read input tokens 299486

1. **Assignment**
   - T-000-01 (AG-000-01, PROMPT-000). Write a standard-library Python tool that computes checklist progress metrics, with a CLI and unit tests.

2. **Work completed**
   - `compute(reqs)` and a CLI `main()` are implemented as specified.
   - `compute` checks each item's status (stripped, case-sensitive) against the 9 valid statuses.
   - It raises `ValueError` with the item id for a missing or unknown status and for a duplicate id.
   - The CLI prints the result as JSON and exits 0. It exits 2 with a one-line stderr message on bad JSON, a `ValueError`, a missing file, or the wrong number of arguments.

3. **Files created**
   - `tools/checklist_progress.py`
   - `tools/test_checklist_progress.py` (12 unittest tests)

4. **Files modified**
   - None.

5. **Important decisions**
   - A non-array JSON top level is treated as invalid input (exit 2). The spec didn't cover this case.
   - Non-dict items are reported as having a missing status, using id `None`.
   - Error messages are collapsed to a single line, so the "one-line error" rule holds even if an id contains a newline.
   - Duplicate ids are checked before the status check, so an item that is both a duplicate and has a bad status reports the duplicate.
   - JSON output is pretty-printed with `indent=2`.

6. **Tests performed (exact commands)**
   - `python3 -m unittest discover -s tools -v`
   - `python3 tools/checklist_progress.py /nope`
   - `git status --short`

7. **Test results**
   - All 12 tests pass.
   - The missing-file CLI run printed `error: [Errno 2] No such file or directory: '/nope'`.
   - `git status` shows only `tools/` as untracked.
   - I did not run the CLI end to end on a valid file. Sandbox command restrictions blocked that command. The success path (exit 0 and JSON output) is covered only by the in-process `test_ok`, which calls `main()` directly.
   - The shell exit code for the failing CLI run was also not captured. Exit code 2 is verified only through `main()`'s return value in the tests.

8. **Known defects**
   - None known.

9. **Remaining work**
   - None for this task.

10. **Risks**
    - Running the tests created `tools/__pycache__/`. It is untracked and wasn't removed, because the brief says no deletions. It should not be committed.
    - Boolean or numeric ids are accepted without complaint. Only duplicates are checked.

11. **Dependencies**
    - Python 3 standard library only.

12. **Confidence and limitations**
    - Confidence is high that the spec is met. The limitation is the missing end-to-end CLI run described in section 7.

13. **Recommended next steps**
    - Have QA or the coordinator run `python3 tools/checklist_progress.py <file>` on a real checklist JSON and check the exit codes in a shell.
    - Add `__pycache__` to `.gitignore` if the repo has none.
    - Review, then commit.

## Change log
- 2026-11-26 Migrated into repository docs/org (PROMPT-001, T-001-01); paths updated; no rule changed.
