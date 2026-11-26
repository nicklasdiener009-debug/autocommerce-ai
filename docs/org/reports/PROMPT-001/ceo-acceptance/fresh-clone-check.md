# CEO fresh-clone check (R-081, R-093)

Run by the CEO on 2026-11-26 between 01:04 and 01:06 UTC, in the CEO sandbox, independently of AG-001-07.

1. `git clone --branch claude/project-thread-lpughg` at commit 358a8cf into an empty directory.
2. Installed Node from `.nvmrc` with nvm: `node -v` gave v26.13.1. Then `corepack prepare pnpm@10.28.0 --activate`: `pnpm -v` gave 10.28.0.
3. `pnpm install --frozen-lockfile` finished in 14.5 s.
4. `pnpm check` exited 0. That covers format, lint, typecheck, tests and both builds. Turbo build: "2 successful, 2 total". The backend and frontend builds completed, and the storefront prerendered `/` and `/_not-found`.

Not run here: `docker compose up`, because there is no Docker daemon in the CEO sandbox, so the running-services checks (/health, admin, store API) were not run. Those checks are AG-001-07's own and are not independently verified. On GitHub, Stack CI run 45732706784 went green at d0533e3, on a fresh runner.
