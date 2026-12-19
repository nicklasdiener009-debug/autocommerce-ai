#!/usr/bin/env python3
"""Dedupe orphan accepted branches (B163-01). Read-only, no push.

Expects local refs: refs/d/main, refs/d/pr/<name> (open PR heads), refs/d/o/<name> (orphan tips),
fetched with: git fetch --depth=1500 origin +refs/heads/B:refs/d/... (see usage in the report).
For each orphan: (a) ancestor of an open PR head or of another orphan tip, (b) on the skip list,
(c) already in main by patch-id (git cherry, all lines '-'), else trial merge into main
(git merge-tree) and group G1 clean / G2 money-webhook conflict / G3 other conflict.

usage: python3 scripts/org/dedupe_orphans.py [--resolutions FILE] [--out FILE]
"""
import argparse
import re
import subprocess

MONEY = re.compile(r"stripe-webhook|invoicing|/calc\.ts|supplier-order|payments?/|refund|finance|ledger")


def git(*a):
    return subprocess.run(["git", *a], capture_output=True, text=True)


def refs(prefix):
    out = git("for-each-ref", "--format=%(refname) %(objectname)", prefix).stdout.split()
    return {out[i][len(prefix):]: out[i + 1] for i in range(0, len(out), 2)}


def anc(a, b):
    return git("merge-base", "--is-ancestor", a, b).returncode == 0


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--resolutions", default="/mnt/project-files/briefs-0915/MERGE-RESOLUTIONS.md")
    ap.add_argument("--out", default="reports-0915/B163-01-dedupe.md")
    a = ap.parse_args()
    skip = ""
    try:
        skip = "".join(l for l in open(a.resolutions) if l.startswith("Skip ("))
    except OSError:
        pass
    prs, orph = refs("refs/d/pr/"), refs("refs/d/o/")
    rows = {k: [] for k in ("G1", "G2", "G3", "in-open-PR", "in-main", "skip-list", "in-other-orphan")}
    info = {}
    for name, tip in sorted(orph.items()):
        short = tip[:8]
        pr = [p for p, h in prs.items() if anc(tip, h)]
        if pr:
            rows["in-open-PR"].append((name, short, ",".join(pr)))
            continue
        if short in skip or name in skip or name.split("-")[0] in skip:
            rows["skip-list"].append((name, short, ""))
            continue
        cher = git("cherry", "refs/d/main", tip).stdout.split("\n")
        cher = [c for c in cher if c]
        if cher and all(c.startswith("-") for c in cher) or anc(tip, "refs/d/main"):
            rows["in-main"].append((name, short, "patch-equivalent"))
            continue
        sup = [o for o, h in orph.items() if h != tip and anc(tip, h)]
        if sup:
            rows["in-other-orphan"].append((name, short, ",".join(sup)))
            continue
        mt = git("merge-tree", "--write-tree", "--name-only", "--no-messages", "refs/d/main", tip)
        files = [x for x in mt.stdout.splitlines()[1:] if x.strip()] if mt.returncode == 1 else []
        g = "G1" if mt.returncode == 0 else ("G2" if any(MONEY.search(f) for f in files) else "G3")
        rows[g].append((name, short, ", ".join(files)))
    with open(a.out, "w") as f:
        f.write("# B163-01 orphan dedupe\n\nRerun: `python3 scripts/org/dedupe_orphans.py` "
                "(needs refs/d/* fetched, see script docstring).\n\n")
        f.write("Counts: " + ", ".join(f"{k}={len(v)}" for k, v in rows.items()) + "\n")
        for k, v in rows.items():
            f.write(f"\n## {k} ({len(v)})\n\n")
            for n, s, x in v:
                f.write(f"- task/{n} {s}" + (f": {x}" if x else "") + "\n")
    print(open(a.out).read().split("\n\n")[2])


main()
