#!/usr/bin/env python3
"""PreToolUse Bash hook: steer known noisy commands to scripts/org/quiet.sh.

It never grants permissions and never edits the command. For a match it blocks that one call
with a reason that tells Claude the exact wrapped command to run instead; the wrapped command then
goes through the user's normal permission flow. Reads the hook JSON on stdin. Only a plain,
single command from the allowlist is matched
(optional leading VAR=value words; no pipes, redirects, chaining, substitution or newlines).
Everything else, and any error here, passes through untouched (exit 0, no output).
Disable with AC_QUIET_HOOK=off. Standard library only.
"""
from __future__ import annotations

import json
import pathlib
import re
import shlex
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
WATCH = re.compile(r"(--watch\b|--watchAll\b|:watch\b|\bwatch\b|\bdev\b|\bstart\b|--ui\b|--headed\b|--debug\b)")
WRAPPER = str(pathlib.Path(__file__).resolve().with_name("quiet.sh"))
NOISY_RE = [re.compile(f"^{p}$") for p in NOISY]


def rewrite(cmd: str) -> str | None:
    cmd = cmd.strip()
    if not cmd or UNSAFE.search(cmd):
        return None
    words = cmd.split(" ")
    i = 0
    while i < len(words) and ENV.match(words[i]):
        i += 1
    rest = " ".join(words[i:])
    if rest.split(" ")[0].endswith("quiet.sh") or WATCH.search(rest):
        return None
    if not any(r.match(rest) for r in NOISY_RE):
        return None
    # env words go first so `quiet.sh` still sees them through `env`
    prefix = "env " + " ".join(words[:i]) + " " if i else ""
    return f"{prefix}{shlex.quote(WRAPPER)} {rest}"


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
        print(json.dumps({
            "hookSpecificOutput": {
                "hookEventName": "PreToolUse",
                "permissionDecision": "deny",
                "permissionDecisionReason": (
                    "Noisy command: not run, to keep the log out of context. Re-run exactly this "
                    "instead (it keeps the full log in /tmp/ac-quiet and prints a short summary): "
                    + new + "  (to bypass, pipe it, e.g. `| cat`, or set AC_QUIET_HOOK=off)"
                ),
            }
        }))
    except Exception:
        return 0
    return 0


if __name__ == "__main__":
    sys.exit(main())
