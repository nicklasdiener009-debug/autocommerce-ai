# T-001-01 revision 1 (CEO, from independent review AG-001-05)
Fix these validator defects in scripts/check_docs.py and add a failing-then-passing unit test for each in scripts/tests/test_check_docs.py:
1. F-10: footnote definitions `[^1]: text` must not be parsed as link reference definitions.
2. F-11: links whose title contains escaped quotes `[q](x.md "a \"b\" c")`, parenthesised titles `[t](x.md (title))`, and angle-bracket destinations with spaces `[s](<no such.md>)` must be checked (missing target reported).
3. F-12: a fenced block closes only on a fence of the same character with length >= the opening run; 4-space indented code blocks (not inside a list item) are code and their links are ignored.
4. F-13: duplicate heading slugs follow github-slugger: keep appending -N until the slug is unused, recording every generated slug (Dup, Dup, Dup-1 -> dup, dup-1, dup-1-1).
5. F-14: strip `?query` from link targets before resolving.
6. Add `record` and `report` to the allowed Status values wherever the script or manifest lists them (if it does).
Rules: edit only scripts/**; no git; one simple shell command at a time. Then run `python3 -m unittest discover -s scripts/tests -v` and `python3 scripts/check_docs.py` (whole repo, no flags; must exit 0) and report with the 14-item completion report.
