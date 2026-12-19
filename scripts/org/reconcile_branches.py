#!/usr/bin/env python3
"""Reconcile accepted task/* branches against main and open PRs (B161-03).

Lists every branch with an ACCEPT-type review in the ledger that is neither merged
into main nor in a PR, trial-merges the orphans (no push) and writes a markdown report.

usage: python3 scripts/org/reconcile_branches.py [--repo OWNER/NAME] [--out FILE]
         [--ledger FILE] [--resolutions FILE] [--depth N] [--no-trial]
Needs: gh (REST only), git, a clone of the repo as cwd. Re-runnable; read-only on GitHub.
"""
import argparse
import json
import os
import re
import subprocess
import sys

LEDGER = "/mnt/project-files/state/ledger.jsonl"
RESOLUTIONS = "/mnt/project-files/briefs-0915/MERGE-RESOLUTIONS.md"
ACCEPT = ("ACCEPT",)
UNRESOLVED = set()


def run(args, check=False):
    p = subprocess.run(args, capture_output=True, text=True)
    if check and p.returncode:
        raise SystemExit(f"{' '.join(args[:3])} failed: {p.stderr[:200]}")
    return p


def gh(path, *flags):
    p = run(["gh", "api", *flags, path])
    if p.returncode:
        return None
    return json.loads(p.stdout) if p.stdout.strip() else None


def read_ledger(path):
    done, revs = {}, []
    for line in open(path):
        try:
            o = json.loads(line)
        except ValueError:
            continue
        if o.get("ev") == "DONE" and o.get("br"):
            done.setdefault(o["id"], []).append((o["br"], o.get("sha", "")))
        elif o.get("ev") == "REV" and str(o.get("v", "")).startswith(ACCEPT):
            revs.append(o)
    return done, revs


def candidates(done, revs, heads=None):
    """branch -> {sha, irs, ids} for accepted work. A REV with br wins; else DONE br of same id."""
    out = {}
    for r in revs:
        pairs = []
        if r.get("br"):
            pairs.append((r["br"], r.get("sha", "")))
        elif r["id"] in done:
            pairs = done[r["id"]]
        if not pairs and heads:
            # REV id is the reviewed brief: match task/<id>* branch names, else the reviewed sha
            byname = [b for b in heads if b.startswith("task/" + r["id"])]
            bysha = [b for b, h in heads.items() if r.get("sha") and h.startswith(r["sha"][:7])]
            pairs = [(b, r.get("sha", "")) for b in (byname or bysha)]
            if not pairs:
                UNRESOLVED.add((r["id"], r.get("sha", ""), r.get("ir", "?")))
        for br, sha in pairs:
            if not br.startswith("task/"):
                continue
            c = out.setdefault(br, {"sha": sha, "irs": set(), "ids": set(), "v": r.get("v")})
            c["irs"].add("IR-" + str(r.get("ir", "?")))
            c["ids"].add(r["id"])
            # accepted sha is the reviewed one; prefer it, else latest DONE
            if r.get("sha"):
                c["sha"] = r["sha"]
    return out


def remote_heads():
    p = run(["git", "ls-remote", "--heads", "origin"], check=True)
    return {l.split("refs/heads/", 1)[1]: l.split()[0] for l in p.stdout.splitlines() if "refs/heads/" in l}


def prs(repo):
    m, page = {}, 1
    while True:
        d = gh(f"repos/{repo}/pulls?state=all&per_page=100&page={page}")
        if not d:
            break
        for p in d:
            m.setdefault(p["head"]["ref"], []).append(
                (p["number"], "merged" if p.get("merged_at") else p["state"]))
        if len(d) < 100:
            break
        page += 1
    return m


def skip_set(path):
    if not os.path.exists(path):
        return set()
    txt = open(path).read()
    skip = set()
    for line in txt.splitlines():
        if line.startswith("Skip ("):
            skip |= set(re.findall(r"\b[0-9a-f]{8}\b", line))
            skip |= set(re.findall(r"\b(?:B|AG-)[\w-]+", line))
    return skip


def compare(repo, base, sha):
    d = gh(f"repos/{repo}/compare/{base}...{sha}")
    return d["status"] if d else None


def trial(branch, depth):
    """Trial merge of branch into main with merge-tree (no checkout, no push)."""
    r = run(["git", "fetch", "-q", f"--depth={depth}", "origin",
             "+refs/heads/main:refs/recon/main", f"+refs/heads/{branch}:refs/recon/tip"])
    if r.returncode:
        return "fetch-failed", []
    mt = run(["git", "merge-tree", "--write-tree", "--name-only", "--no-messages",
              "refs/recon/main", "refs/recon/tip"])
    if mt.returncode == 0:
        return "clean", []
    lines = mt.stdout.splitlines()
    if mt.returncode == 1 and len(lines) > 1:
        return "conflict", [x for x in lines[1:] if x.strip()]
    return "no-merge-base(shallow)", []


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--repo", default="nicklasdiener009-debug/autocommerce-ai")
    ap.add_argument("--out", default="reports-0915/B161-03-reconcile.md")
    ap.add_argument("--ledger", default=LEDGER)
    ap.add_argument("--resolutions", default=RESOLUTIONS)
    ap.add_argument("--depth", type=int, default=300)
    ap.add_argument("--no-trial", action="store_true")
    a = ap.parse_args()

    done, revs = read_ledger(a.ledger)
    heads = remote_heads()
    cand = candidates(done, revs, heads)
    pr = prs(a.repo)
    skips = skip_set(a.resolutions)
    rows = []
    for br, c in sorted(cand.items()):
        tip = heads.get(br)
        sha = (tip or c["sha"] or "")[:8]
        irs = ",".join(sorted(c["irs"]))
        if not tip:
            rows.append((br, sha, irs, "branch-gone", "", []))
            continue
        cmp = compare(a.repo, "main", tip)
        brs = pr.get(br, [])
        prtxt = ",".join(f"#{n}({s})" for n, s in brs)
        if cmp in ("identical", "behind"):
            st = "merged"
        elif any(s in ("open", "merged") for _, s in brs):
            st = "in-pr"
        elif tip[:8] in skips or any(i in skips for i in c["ids"]) or br.split("/", 1)[1] in skips:
            st = "skipped-on-purpose"
        else:
            st = "orphan"
        extra = []
        if st == "orphan" and not a.no_trial:
            t, files = trial(br, a.depth)
            st = f"orphan[{t}]"
            extra = files
        rows.append((br, sha, irs, st, prtxt, extra))

    order = {"orphan": 0, "in-pr": 1, "skipped": 2, "merged": 3, "branch-gone": 4}
    rows.sort(key=lambda r: (order.get(re.split(r"[\[-]", r[3])[0], 9), r[0]))
    cnt = {}
    for r in rows:
        k = r[3].split("[")[0]
        cnt[k] = cnt.get(k, 0) + 1
    with open(a.out, "w") as f:
        f.write("# B161-03 branch reconciliation\n\n")
        f.write(f"Source: ledger ACCEPT REVs ({len(cand)} task/* branches). Rerun: "
                "`python3 scripts/org/reconcile_branches.py`.\n\n")
        f.write("Counts: " + ", ".join(f"{k}={v}" for k, v in sorted(cnt.items())) + "\n\n")
        f.write("| branch | sha | IR | status | PR |\n|---|---|---|---|---|\n")
        for br, sha, irs, st, p, _ in rows:
            f.write(f"| {br} | {sha} | {irs} | {st} | {p} |\n")
        orph = [r for r in rows if r[3].startswith("orphan")]
        f.write(f"\n## Orphans ({len(orph)}): conflict files with main (trial merge, no push)\n\n")
        for br, sha, irs, st, p, files in orph:
            f.write(f"- {br} {sha} {irs} {st}: " + (", ".join(files[:12]) if files else "-") + "\n")
        f.write(f"\n## Accepted reviews with no resolvable branch ({len(UNRESOLVED)})\n\n")
        for i, s_, ir in sorted(UNRESOLVED):
            f.write(f"- {i} sha={s_} IR-{ir}\n")
        f.write("\n## Proposed PR briefs\n\n")
        for br, sha, irs, st, p, files in orph:
            note = "resolve conflicts" if files else "clean merge"
            f.write(f"- PR-{br.split('/',1)[1]} model=sonnet: open PR from {br}@{sha} ({irs}); {note}"
                    + (f" in {', '.join(files[:4])}" if files else "") + ". Merge only per D-019.\n")
    print(f"wrote {a.out}: " + ", ".join(f"{k}={v}" for k, v in sorted(cnt.items())))


if __name__ == "__main__":
    sys.exit(main())
