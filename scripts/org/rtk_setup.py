#!/usr/bin/env python3
"""SessionStart option: install RTK (https://github.com/rtk-ai/rtk) when asked. OFF by default.

Does nothing unless AC_INSTALL_RTK=1 is set in the environment. Never fails the session:
every problem is reported on stderr and the exit code stays 0. Pin a commit with AC_RTK_REV (recommended). Installs with
`cargo install --git https://github.com/rtk-ai/rtk` only when cargo exists and rtk does not.
RTK is a command-output compressor; use it alongside or instead of scripts/org/quiet.sh.
Standard library only.
"""
from __future__ import annotations

import os
import shutil
import subprocess
import sys


def main() -> int:
    if os.environ.get("AC_INSTALL_RTK") != "1":
        return 0
    if shutil.which("rtk"):
        print("rtk already installed", file=sys.stderr)
        return 0
    if not shutil.which("cargo"):
        print("AC_INSTALL_RTK=1 but cargo is not installed; skipping RTK", file=sys.stderr)
        return 0
    try:
        subprocess.run(
            ["cargo", "install", "--git", "https://github.com/rtk-ai/rtk", *(["--rev", os.environ["AC_RTK_REV"]] if os.environ.get("AC_RTK_REV") else [])],
            check=False, timeout=900, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
        )
    except Exception as exc:  # noqa: BLE001
        print(f"rtk install failed: {exc}", file=sys.stderr)
    print("rtk installed" if shutil.which("rtk") else "rtk install did not succeed; continuing", file=sys.stderr)
    return 0


if __name__ == "__main__":
    sys.exit(main())
