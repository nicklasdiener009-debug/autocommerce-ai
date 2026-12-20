#!/usr/bin/env python3
"""Rebuild the progress reconciliation JSON and index page from the ledger.

One command for the final run (FINAL-10):

    python3 scripts/org/progress_regen.py            # dry run: prints the diff, writes nothing
    python3 scripts/org/progress_regen.py --write    # writes reconciliation-<date>.json and index-<date>.html

Inputs (all read only):
  --base       previous reconciliation JSON ({date, main, rows[{id, old, new, evidence}]})
  --ledger     state/ledger.jsonl; the latest ROW event per id wins:
               {"ev":"ROW","id":"P012-06","v":"VERIFIED|FAIL|PASS|<status>","why":...,"rep":...}
               PASS clears an earlier FAIL and keeps the row's base status.
  --reports    stage reports directory; a stage row (P009-24 ...) is lifted to at least
               IMPLEMENTED when its stage report is no longer a draft and says "accepted".
               It is never lifted to VERIFIED from a report alone, and never lowered.

Scoring (same as the 2026-12-19 page): VERIFIED 100, IMPLEMENTED 90, AWAITING VERIFICATION 80,
AWAITING REVIEW 60, REVISION REQUIRED 40, IN PROGRESS 30, NOT STARTED 0. A bar is the mean of
its rows; test mode is the mean of all rows; live = 85% test mode + 15% go-live decisions
(--golive, default 10). Bars are grouped by row id prefix. Stdlib only, no network.
"""
import argparse
import datetime
import json
import re
import sys
from pathlib import Path

WEIGHTS = {
    "VERIFIED": 100,
    "IMPLEMENTED": 90,
    "AWAITING VERIFICATION": 80,
    "AWAITING REVIEW": 60,
    "REVISION REQUIRED": 40,
    "IN PROGRESS": 30,
    "NOT STARTED": 0,
}
# Ledger ROW verdicts that are not statuses.
VERDICTS = {"VERIFIED": "VERIFIED", "FAIL": "REVISION REQUIRED"}
# PASS: a re-review accepted the fix for an earlier FAIL. It clears the FAIL
# (the latest ROW event wins) and the row keeps its base status: a review
# pass alone never raises a row (to VERIFIED it needs a ROW VERIFIED).
PASS = "PASS"
STAGE_ROWS = {
    "009": "P009-24",
    "010": "P010-11",
    "011": "P011-13",
    "012": "P012-08",
    "013": "P013-10",
    "014": "P014-11",
    "015": "P015-14",
}
BARS = [
    ("P004-", "PROMPT-004 suppliers"),
    ("P005-", "PROMPT-005 research"),
    ("P006-", "PROMPT-006 validation"),
    ("P007-", "PROMPT-007 several stores"),
    ("P008-", "PROMPT-008 measurement"),
    ("P009-", "PROMPT-009 orders & fulfilment"),
    ("P010-", "PROMPT-010 customer service"),
    ("P011-", "PROMPT-011 runtime CEO"),
    ("P012-", "PROMPT-012 pricing & profit"),
    ("P013-", "PROMPT-013 marketing"),
    ("P014-", "PROMPT-014 multi-store / i18n"),
    ("P015-", "PROMPT-015 integrated ops"),
    ("P0915-", "Cross-programme 009-015"),
    ("RST-", "Restoration & org setup"),
]


def round_half_up(x):
    return int(x + 0.5)


def read_ledger_rows(path):
    """Latest ROW event per id, in ledger order. Returns ({id: (status, evidence)}, [warnings]).

    status is None for PASS: keep the base status, replace the evidence.
    """
    rows, warnings = {}, []
    p = Path(path)
    if not p.exists():
        return rows, ["ledger not found: %s" % path]
    for n, line in enumerate(p.read_text().splitlines(), 1):
        line = line.strip()
        if not line:
            continue
        try:
            e = json.loads(line)
        except ValueError:
            warnings.append("ledger line %d is not JSON" % n)
            continue
        if not isinstance(e, dict) or e.get("ev") != "ROW" or not isinstance(e.get("id"), str):
            continue
        v = e.get("v")
        status = None if v == PASS else VERDICTS.get(v, v)
        if status is not None and status not in WEIGHTS:
            warnings.append("ROW %s: unknown verdict %r ignored" % (e["id"], v))
            continue
        ev = "ledger ROW %s" % v
        if e.get("why"):
            ev += ": %s" % e["why"]
        if e.get("rep"):
            ev += " (%s)" % e["rep"]
        rows[e["id"]] = (status, ev)
    return rows, warnings


def accepted_stage_reports(reports_dir):
    """{stage: file name} for stage reports that are not drafts and say accepted."""
    out = {}
    for stage in STAGE_ROWS:
        f = Path(reports_dir) / ("stage-report-%s.md" % stage)
        if not f.exists():
            continue
        head = f.read_text().splitlines()[:6]
        title = head[0] if head else ""
        status = next((l for l in head if l.startswith("Status:")), "")
        if "DRAFT" in title.upper():
            continue
        if re.match(r"Status:\s*accepted", status, re.I):
            out[stage] = f.name
    return out


def regenerate(base, ledger_rows, accepted):
    """New rows list: [{id, old, new, evidence}] where old is the base 'new'."""
    ledger_ids = set(ledger_rows)
    out = []
    for r in base["rows"]:
        old, new, evidence = r["new"], r["new"], r.get("evidence", "")
        if r["id"] in ledger_rows:
            status, evidence = ledger_rows[r["id"]]
            new = status if status is not None else old
        else:
            for stage, row_id in STAGE_ROWS.items():
                if r["id"] == row_id and stage in accepted and WEIGHTS[new] < WEIGHTS["IMPLEMENTED"]:
                    new = "IMPLEMENTED"
                    evidence = "stage report %s accepted in test mode with leftovers" % accepted[stage]
        out.append({"id": r["id"], "old": old, "new": new, "evidence": evidence})
    known = {r["id"] for r in base["rows"]}
    unknown = sorted(ledger_ids - known)
    return out, unknown


def bar_scores(rows):
    bars = []
    for prefix, label in BARS:
        vals = [WEIGHTS[r["new"]] for r in rows if r["id"].startswith(prefix)]
        if vals:
            bars.append((label, round_half_up(sum(vals) / len(vals))))
    return bars


def totals(rows, golive):
    n = len(rows)
    test = sum(WEIGHTS[r["new"]] for r in rows) / n
    live = 0.85 * test + 0.15 * golive
    counts = {}
    for r in rows:
        counts[r["new"]] = counts.get(r["new"], 0) + 1
    return test, live, counts


def diff_text(base, rows, bars_old, bars_new, tot_old, tot_new):
    lines = []
    changed = [r for r, b in zip(rows, base["rows"]) if r["new"] != b["new"]]
    lines.append("rows: %d, changed: %d" % (len(rows), len(changed)))
    for r in changed:
        lines.append("  %-12s %-22s -> %-22s %s" % (r["id"], r["old"], r["new"], r["evidence"][:90]))
    old = dict(bars_old)
    for label, v in bars_new:
        if old.get(label) != v:
            lines.append("bar %-34s %s%% -> %s%%" % (label, old.get(label), v))
    lines.append("test mode %.1f%% -> %.1f%%, live %.1f%% -> %.1f%%" % (tot_old[0], tot_new[0], tot_old[1], tot_new[1]))
    return "\n".join(lines)


PAGE = """<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>AutoCommerce – overall progress</title>
<meta name="claude:search" content="Single-page progress dashboard for the AutoCommerce build. Shows overall percent to done in test mode and to live, plus a progress bar for each programme.">
<style>
body{font:16px/1.4 system-ui,sans-serif;margin:0;padding:16px;max-width:640px;margin:auto;background:#fafafa;color:#1a1a1a}
h1{font-size:22px;margin:0}h2{font-size:15px;margin:22px 0 8px;text-transform:uppercase;letter-spacing:.04em;color:#555}
.sub{color:#666;font-size:13px;margin:4px 0 16px}
.big{display:flex;gap:10px}.card{flex:1;background:#fff;border:1px solid #ddd;border-radius:12px;padding:12px;text-align:center}
.card b{font-size:34px;display:block}.card span{font-size:13px;color:#555}
.row{margin:10px 0}.row div.l{display:flex;justify-content:space-between;font-size:14px}
.bar{height:12px;background:#e6e6e6;border-radius:6px;overflow:hidden;margin-top:3px}.bar i{display:block;height:100%;background:#2b7a4b}
.bar i.e{background:#c98a1b}.tag{font-size:11px;color:#888}
.note{font-size:13px;color:#555;background:#fff;border:1px solid #ddd;border-radius:10px;padding:10px;margin-top:20px}
</style></head><body>
<h1>AutoCommerce – how far are we?</h1>
<div class="sub">As of __DATE__ · re-score against main __MAIN__ (__N__ rows, reconciliation-__ISO__.json)</div>
<div class="big">
<div class="card"><b>__TEST__%</b><span>to "done in test mode"</span></div>
<div class="card"><b>__LIVE__%</b><span>to "live"</span></div></div>
<h2>Programmes</h2>
<div id="p"></div>
<div class="note"><b>How it is computed.</b> Each of the __N__ checklist rows (docs/org/checklist/programme-checklist.json) is scored by evidence: VERIFIED 100%, IMPLEMENTED 90%, AWAITING VERIFICATION 80%, AWAITING REVIEW 60%, REVISION REQUIRED 40%, IN PROGRESS 30%, NOT STARTED 0%. A bar is the average of its rows. <b>Test mode</b> = average over all rows (__COUNTS__). <b>Live</b> = 85% test mode + 15% go-live owner decisions (__GOLIVE__%). Amber bar is an estimate. Rows that cannot be verified in test mode keep their status and reason in the reconciliation file.</div>
<script>
const D=__DATA__;
document.getElementById('p').innerHTML=D.map(([n,v,e])=>`<div class="row"><div class="l"><span>${n}${e?' <span class="tag">est.</span>':''}</span><b>${v}%</b></div><div class="bar"><i class="${e?'e':''}" style="width:${v}%"></i></div></div>`).join('');
</script></body></html>
"""


def render_page(date, main, rows, bars, test, live, counts, golive):
    data = [[label, v, 0] for label, v in bars] + [["Go-live owner decisions", golive, 1]]
    human = datetime.date.fromisoformat(date).strftime("%d %b %Y").lstrip("0")
    cnt = ", ".join("%d %s" % (counts[k], k.lower()) for k in WEIGHTS if k in counts)
    rep = {
        "__DATE__": human,
        "__ISO__": date,
        "__MAIN__": main,
        "__N__": str(len(rows)),
        "__TEST__": str(round_half_up(test)),
        "__LIVE__": str(round_half_up(live)),
        "__COUNTS__": cnt,
        "__GOLIVE__": str(golive),
        "__DATA__": json.dumps(data, ensure_ascii=False),
    }
    page = PAGE
    for k, v in rep.items():
        page = page.replace(k, v)
    return page


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--base", default="/mnt/project-files/progress/reconciliation-2026-12-19.json")
    ap.add_argument("--ledger", default="/mnt/project-files/state/ledger.jsonl")
    ap.add_argument("--reports", default="docs/org/reports/PROMPT-009-015")
    ap.add_argument("--out", default="/mnt/project-files/progress")
    ap.add_argument("--date", default=datetime.date.today().isoformat())
    ap.add_argument("--main", default=None, help="main sha for the page (default: the base's)")
    ap.add_argument("--golive", type=int, default=10)
    ap.add_argument("--write", action="store_true", help="write files (default is a dry run)")
    a = ap.parse_args(argv)

    base = json.loads(Path(a.base).read_text())
    ledger_rows, warnings = read_ledger_rows(a.ledger)
    accepted = accepted_stage_reports(a.reports)
    rows, unknown = regenerate(base, ledger_rows, accepted)
    for u in unknown:
        warnings.append("ledger ROW id not in the base checklist ignored: %s" % u)
    bars_old = bar_scores([{"id": r["id"], "new": r["new"]} for r in base["rows"]])
    bars_new = bar_scores(rows)
    tot_old = totals(base["rows"], a.golive)[:2]
    test, live, counts = totals(rows, a.golive)
    print(diff_text(base, rows, bars_old, bars_new, tot_old, (test, live)))
    print("accepted stage reports: %s" % (", ".join(sorted(accepted)) or "none"))
    for w in warnings:
        print("warning: %s" % w, file=sys.stderr)
    if not a.write:
        print("dry run: nothing written (use --write)")
        return 0
    out = Path(a.out)
    main_sha = a.main or base.get("main", "unknown")
    (out / ("reconciliation-%s.json" % a.date)).write_text(
        json.dumps({"date": a.date, "main": main_sha, "rows": rows}, indent=1, ensure_ascii=False) + "\n"
    )
    (out / ("index-%s.html" % a.date)).write_text(
        render_page(a.date, main_sha, rows, bars_new, test, live, counts, a.golive)
    )
    print("wrote reconciliation-%s.json and index-%s.html in %s" % (a.date, a.date, out))
    return 0


if __name__ == "__main__":
    sys.exit(main())
