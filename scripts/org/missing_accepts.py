#!/usr/bin/env python3
"""List accepted reviews whose reviewed sha is not in main, not in an open PR, not skipped (B163-08).

Sources: every IR-W2-*.md in the reviews dir (Verdict line + SHA) and every ledger REV with an ACCEPT*
verdict. Needs refs/all/* (git fetch origin '+refs/heads/*:refs/all/*') and gh for open PR heads.
Read-only. usage: python3 scripts/org/missing_accepts.py [--reviews DIR] [--ledger FILE]
  [--resolutions FILE] [--repo OWNER/NAME] [--out FILE]
"""
import argparse
import glob
import json
import re
import subprocess

MONEY = re.compile(r"stripe|invoic|/calc\.ts|supplier-order|payment|refund|finance|ledger|webhook|pricing|promotion|checkout", re.I)


def git(*a):
    return subprocess.run(["git", *a], capture_output=True, text=True)


def anc(a, b):
    return git("merge-base", "--is-ancestor", a, b).returncode == 0


def collect(reviews, ledger):
    found = {}  # sha(40 or short) -> {irs, src, verdict}
    for f in sorted(glob.glob(f"{reviews}/IR-W2-*.md")):
        head = open(f, errors="replace").read(3000)
        m = re.search(r"^# IR-W2-(\w+)", head, re.M) or re.search(r"IR-W2-(\w+)", f)
        v = re.search(r"Verdict:\s*([^\n.(]*)", head)
        shas = re.findall(r"\b[0-9a-f]{7,40}\b", " ".join(re.findall(r"SHA[^\n]*", head)))
        if not (v and m and shas) or not v.group(1).strip().upper().startswith("ACCEPT"):
            continue
        for s in shas:
            e = found.setdefault(s, {"irs": set(), "v": v.group(1).strip(), "text": head})
            e["irs"].add("IR-" + m.group(1))
    for line in open(ledger):
        try:
            o = json.loads(line)
        except ValueError:
            continue
        if o.get("ev") == "REV" and str(o.get("v", "")).startswith("ACCEPT") and o.get("sha"):
            e = found.setdefault(o["sha"], {"irs": set(), "v": o["v"], "text": ""})
            e["irs"].add("IR-" + str(o.get("ir", "?")))
    return found


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--reviews", default="/mnt/project-files/reviews")
    ap.add_argument("--ledger", default="/mnt/project-files/state/ledger.jsonl")
    ap.add_argument("--resolutions", default="/mnt/project-files/briefs-0915/MERGE-RESOLUTIONS.md")
    ap.add_argument("--repo", default="nicklasdiener009-debug/autocommerce-ai")
    ap.add_argument("--out", default="reports-0915/B163-08-missing-accepts.md")
    a = ap.parse_args()
    try:
        skip = "".join(l for l in open(a.resolutions) if l.startswith("Skip ("))
    except OSError:
        skip = ""
    prs = json.loads(subprocess.run(
        ["gh", "api", f"repos/{a.repo}/pulls?state=open&per_page=100"], capture_output=True, text=True).stdout or "[]")
    prheads = {f"#{p['number']}": p["head"]["sha"] for p in prs}
    for h in prheads.values():
        git("fetch", "-q", "origin", h)
    found = collect(a.reviews, a.ledger)
    cats = {k: [] for k in ("missing", "in-main", "in-open-PR", "skipped", "unresolvable")}
    for s, e in sorted(found.items(), key=lambda kv: sorted(kv[1]["irs"])[0]):
        full = git("rev-parse", "--verify", "-q", s + "^{commit}").stdout.strip()
        irs = ",".join(sorted(e["irs"]))
        if not full:
            cats["unresolvable"].append((s[:8], irs, "", ""))
            continue
        if anc(full, "refs/all/main"):
            cats["in-main"].append((s[:8], irs, "", ""))
            continue
        cher = [c for c in git("cherry", "refs/all/main", full).stdout.splitlines() if c]
        if cher and all(c.startswith("-") for c in cher):
            cats["in-main"].append((s[:8], irs, "patch-equivalent", ""))
            continue
        pr = [n for n, h in prheads.items() if anc(full, h)]
        if pr:
            cats["in-open-PR"].append((s[:8], irs, ",".join(pr), ""))
            continue
        if s[:8] in skip:
            cats["skipped"].append((s[:8], irs, "", ""))
            continue
        br = [r.split("refs/all/")[1] for r in git("for-each-ref", "--contains", full, "--format=%(refname)",
              "refs/all").stdout.split() if "refs/all/" in r][:3]
        files = git("diff", "--name-only", f"refs/all/main...{full}").stdout.split()
        money = bool(MONEY.search(" ".join(files)) or MONEY.search(e["text"]))
        cats["missing"].append((s[:8], irs, ",".join(br) or "no-branch", "MONEY" if money else ""))
    with open(a.out, "w") as f:
        f.write("# B163-08 accepted reviews not in main, not in an open PR\n\n")
        f.write("Rerun: `python3 scripts/org/missing_accepts.py`. Sources: reviews dir + ledger REV ACCEPT*.\n\n")
        f.write("Counts: " + ", ".join(f"{k}={len(v)}" for k, v in cats.items()) + "\n\n")
        for k in ("missing", "unresolvable", "in-open-PR", "skipped"):
            f.write(f"## {k} ({len(cats[k])})\n\n")
            rows = sorted(cats[k], key=lambda r: (r[3] != "MONEY", r[1]))
            for s, irs, br, m in rows:
                f.write(f"- {s} {irs} {br} {m}\n".replace("  ", " "))
            f.write("\n")
        f.write("## Proposed briefs (money first)\n\n")
        for s, irs, br, m in sorted(cats["missing"], key=lambda r: (r[3] != "MONEY", r[1])):
            f.write(f"- PR-{s} model={'opus' if m else 'sonnet'}: land accepted {s} ({irs}) from {br.split(',')[0]};"
                    " trial-merge, resolve, one PR, D-019.\n")
    print(open(a.out).read().split("\n")[4])


main()
