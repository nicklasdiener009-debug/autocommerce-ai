All six items are fixed in `scripts/check_docs.py`, and `python3 scripts/check_docs.py` (whole repo, no flags) exits 0. I ran `python3 -m unittest discover -s scripts/tests` without `-v`. All 58 tests pass, 9 of them new.

I did not run the new tests against the old validator first, so I haven't shown them failing before the fix. Each test pairs a passing case with a failing one, so it checks both directions.

1. **F-10:** footnote definitions `[^1]: text` are no longer treated as link reference definitions. A real `[ref]: missing.md` is still checked.
2. **F-11:** links with escaped-quote titles (`"a \"b\" c"`) and parenthesised titles (`(title)`) are now checked. So are angle-bracket destinations with spaces (`<no such.md>`), and a missing target is reported.
3. **F-12:** a fence closes only on the same character with length at least the opening run. 4-space indented code blocks are ignored, but not inside a list item or directly after a paragraph line.
4. **F-13:** duplicate heading anchors follow github-slugger, so `Dup`, `Dup`, `Dup-1` give `dup`, `dup-1`, `dup-1-1`.
5. **F-14:** `?query` is stripped before the link target is resolved.
6. **Status values:** neither the script nor the manifest has an allowed-Status list, so there was nothing to extend with `record` and `report`.

Nothing outside `scripts/**` changed, and I ran no git commands. I did not write the full 14-item completion report.