#!/usr/bin/env bash
# pr-board.sh: table of open PRs (head, mergeable, checks, review by head sha, next action).
# gh api REST only. Writes /mnt/project-files/state/pr-board.md as well. Call via bash (mount is noexec).
set -eu
cd "$(dirname "$0")/../.."
exec python3 scripts/org/pr_board.py --out "${PR_BOARD_OUT:-/mnt/project-files/state/pr-board.md}" "$@"
