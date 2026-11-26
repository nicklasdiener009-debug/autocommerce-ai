#!/usr/bin/env python3
"""CEO held-out acceptance checks for PROMPT-001 (§16). Derived from the prompt, not from agent tests.
Run from the repo root: python3 docs/org/reports/PROMPT-001/ceo-acceptance/accept_foundation.py
Prints PASS/FAIL per check; exit 1 if any FAIL."""
import os, re, subprocess, sys, json, hashlib
R = os.getcwd(); res = []
def chk(name, ok, detail=""): res.append((name, bool(ok), detail))
def read(p): return open(os.path.join(R, p), encoding="utf-8").read()
def ex(p): return os.path.exists(os.path.join(R, p))
git = lambda *a: subprocess.run(["git", *a], capture_output=True, text=True, cwd=R).stdout
# Repository
chk("correct repo remote", "nicklasdiener009-debug/autocommerce-ai" in git("remote", "get-url", "origin"))
chk("original README title preserved", read("README.md").startswith("# autocommerce-ai"))
chk("initial commit in history", "32be242" in git("log", "--format=%h", "--all"))
# compare commit-1 copies against the source hashes recorded in MIGRATION.md (the source folder may change later)
rec = dict(re.findall(r"\| org/(\S+) \| \S+ \| `(\w{64})`", read("docs/org/MIGRATION.md")))
bad = [f for f in git("ls-tree", "-r", "--name-only", "d396231", "docs/org").split()
       if rec.get(f[len("docs/org/"):]) != hashlib.sha256(subprocess.run(["git", "show", "d396231:" + f], capture_output=True, cwd=R).stdout).hexdigest()]
chk("org docs imported byte-for-byte (d396231 vs MIGRATION.md source hashes)", not bad and len(rec) >= 32, ", ".join(bad))
for d in ["docs/org/02-constitution.md","docs/org/05-model-routing.md","docs/org/procedures/update-status.md","docs/org/registers/decisions.md","docs/org/templates/agent-brief.md","docs/org/MIGRATION.md","docs/org/06-project-foundation-audit.md"]:
    chk("exists " + d, ex(d))
r = subprocess.run([sys.executable, "scripts/check_docs.py"], capture_output=True, text=True, cwd=R)
chk("docs validator passes (links, required docs)", r.returncode == 0, r.stdout[-300:])
r = subprocess.run([sys.executable, "-m", "unittest", "discover", "-s", "scripts/tests"], capture_output=True, text=True, cwd=R)
chk("tooling tests pass", r.returncode == 0, r.stderr[-200:])
pat = re.compile(r"(ghp_[A-Za-z0-9]{20,}|github_pat_|sk-ant-[A-Za-z0-9]|AKIA[0-9A-Z]{16}|-----BEGIN [A-Z ]*PRIVATE KEY|xox[bp]-[0-9])")
hits = [l for l in git("grep", "-nIE", pat.pattern, "HEAD").splitlines() if "ceo-acceptance/accept_foundation.py:" not in l]  # the pattern itself is not a secret
chk("no secret patterns in tracked files", not hits, "; ".join(hits[:3]))
chk("no .env file tracked", not [f for f in git("ls-files").split() if re.search(r"(^|/)\.env($|\.)", f) and not f.endswith(".env.example")])
for d in ["docs/engineering/git-workflow.md","docs/engineering/contribution-guide.md","docs/engineering/development-standards.md","docs/engineering/testing-strategy.md","docs/engineering/ci-cd.md","docs/engineering/local-development.md","docs/security/security-baseline.md","docs/architecture/technology-stack-evaluation.md","docs/architecture/initial-system-blueprint.md","docs/architecture/system-overview.md","docs/architecture/repository-structure.md"]:
    chk("exists with Status/Owner block " + d, ex(d) and re.search(r"^Status: .+\nOwner: .+", read(d), re.M))
# GitHub / workflow
wf = read(".github/workflows/ci.yml")
chk("ci.yml least privilege", re.search(r"^permissions:\n  contents: read", wf, re.M))
chk("no pull_request_target anywhere", not any("pull_request_target" in read(".github/workflows/" + f) for f in os.listdir(os.path.join(R, ".github/workflows"))))
chk("no deploy workflow", not any(re.search(r"deploy", f, re.I) for f in os.listdir(os.path.join(R, ".github/workflows"))))
chk("git workflow documents protection plan + D-011", "Branch protection plan" in read("docs/engineering/git-workflow.md") and "D-011" in read("docs/engineering/git-workflow.md"))
# Claude Code
c = read("CLAUDE.md")
for k in ["--dangerously-skip-permissions", "main", "secrets", "docs/org/registers/decisions.md", "completion-report.md", "Approve pending AutoCommerce decisions", "check_docs.py"]:
    chk("CLAUDE.md mentions " + k, k in c)
chk("CLAUDE.md report item count matches template", ("14-item" in c) and "14." in read("docs/org/templates/completion-report.md"))
chk(".claude/settings.json denies push to main", "git push origin main" in read(".claude/settings.json"))
# Decisions / approval gate
dec = read("docs/org/registers/decisions.md")
for d in ["D-010", "D-011", "D-012", "D-013", "D-014"]: chk("decision recorded " + d, "| " + d + " |" in dec)
chk("stack approval recorded with owner reference", re.search(r"D-010 .*APPROVED.*Owner tapped", dec))
chk("blueprint still labelled proposed", re.search(r"^Status: proposed", read("docs/architecture/initial-system-blueprint.md"), re.M))
chk("no unevidenced 'approved by the owner' on proposed docs", not any(re.search(r"^Owner: .*approved by the owner", read(p), re.M) and "Status: proposed" in read(p) for p in ["docs/engineering/git-workflow.md","docs/security/security-baseline.md"]))
# Scope
prod = [f for f in git("ls-files").split() if re.search(r"(scor|scrap|research|supplier|campaign|advert|fulfil)", f, re.I) and f.startswith(("apps/","packages/","services/"))]
chk("no product-feature files in code dirs", not prod, ", ".join(prod[:5]))
fails = [x for x in res if not x[1]]
for n, ok, d in res: print(("PASS " if ok else "FAIL ") + n + ((" :: " + d) if (d and not ok) else ""))
print(f"{len(res)-len(fails)}/{len(res)} passed"); sys.exit(1 if fails else 0)
