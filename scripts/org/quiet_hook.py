#!/usr/bin/env python3
"""PreToolUse Bash hook: rewrite known noisy commands to run through scripts/org/quiet.sh.

Reads the hook JSON on stdin. Only a plain, single command from the allowlist is rewritten
(optional leading VAR=value words; no pipes, redirects, chaining, substitution or newlines).
Everything else, and any error here, passes through untouched (exit 0, no output).
Disable with AC_QUIET_HOOK=off. Standard library only.
"""
from __future__ import annotations

import json
import re
import sys

UNSAFE = re.compile(r"[;&|<>`\n\\]|\$\(|\$\{")
ENV = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*=[\w./:,@-]*$")
NOISY = [
    r"pnpm( -r| --recursive| --filter \S+| -C \S+| --dir \S+)* (run )?(test|test:\S+|lint|typecheck|build|check|e2e\S*)( .*)?",
    r"pnpm( --filter \S+)* exec (jest|vitest|tsc|eslint|playwright|next build|medusa build)( .*)?",
    r"(npx |pnpm exec )?(jest|vitest|tsc|eslint)( .*)?",
    r"(npx |pnpm exec )?playwright test( .*)?",
    r"(npx |pnpm exec )?(next|medusa) build( .*)?",
    r"turbo run (test|lint|typecheck|build)( .*)?",
]
NOISY_RE = [re.compile(f"^{p}$") for p in NOISY]


def rewrite(cmd: str) -> str | None:
    cmd = cmd.strip()
    if not cmd or UNSAFE.search(cmd) or "quiet.sh" in cmd:
        return None
    words = cmd.split(" ")
    i = 0
    while i < len(words) and ENV.match(words[i]):
        i += 1
    rest = " ".join(words[i:])
    if not any(r.match(rest) for r in NOISY_RE):
        return None
    # env words go first so `quiet.sh` still sees them through `env`
    prefix = "env " + " ".join(words[:i]) + " " if i else ""
    return f'{prefix}"$CLAUDE_PROJECT_DIR"/scripts/org/quiet.sh {rest}'


def main() -> int:
    try:
        import os

        if os.environ.get("AC_QUIET_HOOK", "").lower() == "off":
            return 0
        data = json.load(sys.stdin)
        if data.get("tool_name") != "Bash":
            return 0
        tool_input = data.get("tool_input") or {}
        new = rewrite(tool_input.get("command", ""))
        if new is None or tool_input.get("run_in_background"):
            return 0
        updated = dict(tool_input, command=new)
        print(json.dumps({
            "hookSpecificOutput": {
                "hookEventName": "PreToolUse",
                "permissionDecision": "allow",
                "permissionDecisionReason": "AC quiet-output: wrapped noisy command (full log kept in /tmp/ac-quiet)",
                "updatedInput": updated,
            }
        }))
    except Exception:
        return 0
    return 0


if __name__ == "__main__":
    sys.exit(main())
