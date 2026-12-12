#!/usr/bin/env python3
"""Prepare a fresh cloud container for AutoCommerce gates (Node, pnpm, Postgres, Redis).

Every worker thread used to rediscover this. Run once per container:

    python3 scripts/org/cloud_setup.py            # everything
    python3 scripts/org/cloud_setup.py --dry-run  # print the plan only
    source /tmp/ac-env.sh                         # then run the gates

Steps are idempotent: a Node already unpacked, a running cluster or Redis are reused.
Node comes from nodejs.org (version in .nvmrc) and is checked against SHASUMS256.txt.
The Postgres password is a local, throwaway value (AC_LOCAL_DB_PASSWORD, default
below); it is never a real secret. Standard library only (scripts/ rule).
"""
from __future__ import annotations

import argparse
import hashlib
import os
import shlex
import shutil
import subprocess
import sys
import tarfile
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
DEFAULT_PREFIX = "/tmp"
ENV_FILE = "/tmp/ac-env.sh"
LOCAL_DB_PASSWORD = "local-dev-only"
PNPM_STORE = "/tmp/pnpm-store"


def node_version(root: str = ROOT) -> str:
    with open(os.path.join(root, ".nvmrc"), encoding="utf-8") as fh:
        return fh.read().strip().lstrip("v")


def pnpm_version(root: str = ROOT) -> str:
    import json

    with open(os.path.join(root, "package.json"), encoding="utf-8") as fh:
        pm = json.load(fh).get("packageManager", "")
    if not pm.startswith("pnpm@"):
        raise SystemExit("package.json has no pnpm packageManager entry")
    return pm.split("@", 1)[1].split("+", 1)[0]


def node_tarball(version: str) -> str:
    return "node-v%s-linux-x64.tar.xz" % version


def expected_sha(shasums: str, filename: str) -> str:
    """Return the SHA-256 for filename from a SHASUMS256.txt body."""
    for line in shasums.splitlines():
        parts = line.split()
        if len(parts) == 2 and parts[1] == filename:
            return parts[0].lower()
    raise ValueError("no checksum for %s" % filename)


def env_lines(node_bin: str, password: str) -> list[str]:
    return [
        'export PATH="%s:$PATH"' % node_bin,
        "export DB_HOST=localhost",
        "export DB_USERNAME=postgres",
        "export DB_PASSWORD=%s" % shlex.quote(password),
        "export REDIS_URL=redis://localhost:6379",
        "export PNPM_STORE_DIR=%s" % PNPM_STORE,
    ]


def run(cmd: list[str], dry: bool, check: bool = True, **kw) -> int:
    print("+ " + " ".join(cmd), flush=True)
    if dry:
        return 0
    return subprocess.run(cmd, check=check, **kw).returncode


def ensure_node(prefix: str, version: str, dry: bool) -> str:
    name = node_tarball(version)
    home = os.path.join(prefix, name[: -len(".tar.xz")])
    node_bin = os.path.join(home, "bin")
    if os.path.exists(os.path.join(node_bin, "node")):
        print("node %s already at %s" % (version, node_bin))
        return node_bin
    base = "https://nodejs.org/dist/v%s/" % version
    print("+ download %s%s (checksum-verified)" % (base, name))
    if dry:
        return node_bin
    with urllib.request.urlopen(base + "SHASUMS256.txt", timeout=60) as r:
        want = expected_sha(r.read().decode("utf-8"), name)
    archive = os.path.join(prefix, name)
    with urllib.request.urlopen(base + name, timeout=300) as r, open(archive, "wb") as out:
        shutil.copyfileobj(r, out)
    with open(archive, "rb") as fh:
        got = hashlib.sha256(fh.read()).hexdigest()
    if got != want:
        os.remove(archive)
        raise SystemExit("node checksum mismatch: %s != %s" % (got, want))
    with tarfile.open(archive) as tar:
        tar.extractall(prefix, filter="data")
    return node_bin


def ensure_services(password: str, dry: bool) -> None:
    if run(["pg_isready", "-h", "localhost"], dry, check=False) != 0:
        run(["sudo", "pg_ctlcluster", "16", "main", "start"], dry)
    sql = "ALTER USER postgres PASSWORD '%s';" % password.replace("'", "''")
    run(["sudo", "-u", "postgres", "psql", "-qc", sql], dry)
    if run(["redis-cli", "ping"], dry, check=False, stdout=subprocess.DEVNULL) != 0:
        run(["redis-server", "--daemonize", "yes"], dry)


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--prefix", default=DEFAULT_PREFIX)
    ap.add_argument("--skip-install", action="store_true", help="skip pnpm install")
    args = ap.parse_args(argv)
    password = os.environ.get("AC_LOCAL_DB_PASSWORD", LOCAL_DB_PASSWORD)

    node_bin = ensure_node(args.prefix, node_version(), args.dry_run)
    env = dict(os.environ, PATH=node_bin + os.pathsep + os.environ.get("PATH", ""))
    if not shutil.which("pnpm", path=node_bin):
        run(["npm", "install", "-g", "pnpm@" + pnpm_version()], args.dry_run, env=env)
    ensure_services(password, args.dry_run)
    if not args.skip_install:
        run(
            ["pnpm", "install", "--frozen-lockfile", "--store-dir", PNPM_STORE],
            args.dry_run,
            env=env,
            cwd=ROOT,
        )
    lines = env_lines(node_bin, password)
    if not args.dry_run:
        with open(ENV_FILE, "w", encoding="utf-8") as fh:
            fh.write("\n".join(lines) + "\n")
    print("\nNext: source %s" % ENV_FILE)
    return 0


if __name__ == "__main__":
    sys.exit(main())
