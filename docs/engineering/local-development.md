# Local development

Status: proposed
Owner: GitHub/DevOps (AG-001-02)

Stack-neutral setup. The product stack is not approved (D-010), so there is nothing to build or run besides repository tooling.

## Prerequisites
- Git 2.30+
- Python 3.11+ (standard library only; no `pip install` needed for tooling)
- Optional: Docker, only to run actionlint locally ([ci-cd](ci-cd.md))

## Get the code
```
git clone https://github.com/nicklasdiener009-debug/autocommerce-ai.git
cd autocommerce-ai
```
The repository is private; you need access granted by the owner and your own credentials (never share tokens).

## Branches and worktrees
```
git fetch origin
git worktree add ../wt/<TASK-ID> -b task/<TASK-ID>-<slug> origin/main
cd ../wt/<TASK-ID>
```
Never work on `main`; see [git workflow](git-workflow.md).

## Run the checks
```
python3 scripts/check_docs.py                         # exit 0 = docs valid; else one "path:line: message" per problem
python3 -m unittest discover -s scripts/tests -v      # tooling tests
```
Run both before every commit that touches docs or scripts. They are exactly what CI runs.

## Environment and secrets
No environment variables are required now. When the stack arrives, a committed `.env.example` lists variable **names** only; real `.env` files are git-ignored. Never paste secrets into commands, issues or logs.

## Troubleshooting
- `python3: command not found` or version < 3.11: install Python 3.11+.
- `check_docs.py` link errors: fix the relative link or add the missing document; do not delete the check.
- Line-ending noise: `.gitattributes` normalises to LF; configure your editor with `.editorconfig`.

## Pending stack approval (D-010)
Runtime install, dependency install, database/queue containers, seed data, running the apps, hot reload, debugging and per-module test commands will be documented here after the owner approves the stack ([options](../architecture/technology-stack-evaluation.md)).

## Coverage
| Requirement | Heading |
|---|---|
| Clone and prerequisites | Prerequisites; Get the code |
| Branches | Branches and worktrees |
| Run checks | Run the checks |
| Env/secrets | Environment and secrets |
| Stack part | Pending stack approval (D-010) |

## Change log
- 2026-11-26 Claude Code workflow validation (T-001-06): no content change.
