# Staging runbook (private Oracle A1 staging)

Status: proposed
Owner: DevOps (AG-003-01)

How to deploy, operate, back up, restore, update and roll back the **private staging** stack ([`docker-compose.staging.yml`](../../docker-compose.staging.yml), [`Caddyfile.staging`](../../Caddyfile.staging)) on one Oracle Cloud Always Free Ampere A1 VM. Staging is a test environment with synthetic data and Stripe TEST mode. **It is not production and not production-ready.** Design background: [staging-deployment-design.md](staging-deployment-design.md). Arm evidence and R-014: [arm-compatibility.md](arm-compatibility.md). Diagnosis: [troubleshooting.md](troubleshooting.md).

**Current state (2026-11-27, owner answers 14:37 UTC):** nothing is provisioned. P3-01 (Oracle VM) is **not now**, so no VM exists and run C stays blocked. For when a server goes ahead, the owner chose: fully private access with no domain (P3-02, P3-03), Backblaze B2 for backups (P3-04), Mailpit for staging email (P3-05) and a read-only deploy key (P3-06). The stack itself was smoke-tested on amd64 in a cloud session (section 13).

## 1. Prerequisite audit (A1)
Nothing here is assumed. "Owner" means the owner must create, provide or confirm it.

| Item | What exists | Missing / owner question |
|---|---|---|
| OCI tenancy and account | unknown; no credentials are held by Claude | Owner: account exists? home region (EU, e.g. Frankfurt or Amsterdam)? (P3-01) |
| Ampere A1 capacity | unknown | Owner: create `VM.Standard.A1.Flex`; "out of host capacity" means retry later or another availability domain |
| OCPU / memory | design budget 2 OCPU / 12 GB (Oracle page 2026-06-12) | Owner: confirm the tenancy's own limit under Limits, Quotas and Usage |
| OS image and arch | recommended Ubuntu 24.04 LTS aarch64 | Owner picks the image at creation |
| Boot volume / storage | design: 100 GB boot volume (200 GB free total) | Owner sets size at creation |
| VCN, subnet, security list | none | Owner: default VCN wizard; ingress **TCP 22 from the owner's IP only**, nothing else (private model) |
| Firewall on the VM | none | Set up in section 3; Oracle's Ubuntu images ship restrictive iptables rules (GUESS: allow 22 only), which the private model keeps |
| SSH access | none | Owner: an SSH key pair on the Mac; public key pasted at VM creation |
| Domain | none | Not needed for the private model (P3-03) |
| TLS | not needed on the VM in the private model (SSH tunnel encrypts) | Public mode would need a domain and Caddy TLS |
| Backup destination | none; tooling ready (restic, section 9); provider Backblaze B2 (P3-04) | Owner: B2 account, bucket with Object Lock, two scoped keys (section 9) |
| Repository access from the VM | repo is private; the Mac has no GitHub login | Owner: a **read-only deploy key** for this repo (GitHub repo Settings > Deploy keys), free; or copy a branch ZIP |
| Secrets | names only in [`docs/operations/staging/`](staging/) templates | Generated on the VM (`openssl rand`); Stripe TEST key typed by the owner on the VM (section 4.4) |
| Docker and Compose | Compose spec verified with Docker 29.9.3 / Compose 5.7.1 (cloud) | Installed from Docker's apt repo in section 3; versions recorded in run C |
| Stripe TEST webhooks | Stripe CLI forwarder service (same CLI version as CI, v1.55.15) | Uses the owner's TEST key; no dashboard endpoint needed |

## 2. Access model (A2, P1-02)
| Option | Exposure | Domain | Stripe TEST webhooks | Cost | Verdict |
|---|---|---|---|---|---|
| (a) SSH tunnel only | none; only SSH 22 from the owner's IP | no | Stripe CLI forwarder on the VM (outbound only) | free | **recommended** |
| (b) Tailscale or similar mesh VPN | none public; new account and agent | no | Stripe CLI forwarder | free tier | adds a third-party account and a new technology for no gain over (a) |
| (c) Cloudflare Tunnel + Access | public hostname behind a Cloudflare login | yes, on Cloudflare | path-restricted public route `/hooks/payment/...` bypassing Access, or the CLI forwarder | free plan, domain about EUR 10-15/year | good later for showing the shop to others |
| (d) Public Caddy with basic auth / IP allow-list | ports 80/443 open | yes | public `/hooks/payment/...` route exempt from auth | domain cost | largest attack surface; only with a domain and owner decision |

Recommendation (a): nothing listens on a public interface, nothing new to sign up for, no domain. Caddy publishes `127.0.0.1:8000` (shop), `127.0.0.1:9000` (Store API + Medusa admin at `/app`, which still needs a Medusa login) and `127.0.0.1:8025` (mail catcher) on the VM's loopback only. The owner's browser uses `http://localhost:8000`, the same origins as local development, so CORS and Stripe return URLs need no change. Webhooks: the `stripe-cli` service runs `stripe listen` and posts signed events to `backend:9000/hooks/payment/stripe-checkout_stripe-checkout` on the internal network; the backend still verifies every signature. Moving to (c) later replaces `Caddyfile.staging` and the `ports:` lines, nothing else.

Caddy response headers (AG-015-28, `Caddyfile.staging`; validated with `scripts/ops/caddy_validate.sh` and a curl check against stub upstreams):

| Listener | Cache-Control | Security headers |
|---|---|---|
| `:8000` storefront | `/_next/static/*` `public, max-age=31536000, immutable` (hashed files); `/demo/*` one day; anything else keeps Next's value, else `no-cache` | Caddy adds `X-Content-Type-Options`, `Referrer-Policy`, `Permissions-Policy`, COOP `same-origin-allow-popups`; Next owns the CSP (`frame-ancestors 'none'`, `form-action` incl. `checkout.stripe.com` for Stripe test Checkout) and `X-Frame-Options`, so Caddy sends no second CSP |
| `:9000` API + admin | `no-store` (replaces upstream value) | `frame-ancestors 'self'` (no `script-src`: the admin SPA needs inline scripts); Medusa's `X-Frame-Options: SAMEORIGIN` |
| `:8025` mail UI | `no-store` | `X-Frame-Options: DENY`, `frame-ancestors 'none'` |

All listeners compress with zstd and gzip. HSTS is defined as the unused snippet `(hsts)` and is **not active**: browsers ignore it on plain HTTP and the tunnel is plain HTTP. A public TLS mode (owner decision P3-02/P3-03) must add `import hsts` to its sites, and should then consider a stricter nonce-based CSP in Next (not done: needs storefront work).

Outbound traffic (security review S3-09, **accepted for staging**): backend, worker, Caddy and the Stripe forwarder join the `egress` network, whose outbound internet is not filtered. Today nothing fetches a user-supplied URL (catalogue import stores image URLs and never downloads them), so there is no SSRF sink. Any future server-side fetch (image download, supplier feed URL) needs, before it ships, an egress allow-list (forward proxy) and a block on the OCI metadata address `169.254.169.254`. Postgres, Redis, storefront and Mailpit have no internet at all.

## 3. VM preparation (owner + Claude via Remote Control)
Access path: a Remote Control session on the owner's Mac runs `ssh deploy@<vm-ip> '<command>'`. Claude never holds the SSH key, the Stripe key or any password; steps marked **owner terminal** are typed by the owner in their own terminal, not through Remote Control.

1. **Owner (OCI console):** create the VM: shape `VM.Standard.A1.Flex`, 2 OCPU, 12 GB, Ubuntu 24.04 aarch64, 100 GB boot volume, home region, the Mac's SSH public key. Security list ingress: TCP 22 from the owner's public IP only. Note the public IP (it is not a secret, but keep it out of the repo).
2. As `ubuntu`: create the deploy user, harden SSH, install updates.
   ```
   sudo adduser --disabled-password --gecos "" deploy
   sudo install -d -m 700 -o deploy -g deploy /home/deploy/.ssh
   sudo cp ~/.ssh/authorized_keys /home/deploy/.ssh/ && sudo chown deploy:deploy /home/deploy/.ssh/authorized_keys
   printf 'PasswordAuthentication no\nPermitRootLogin no\nKbdInteractiveAuthentication no\n' | sudo tee /etc/ssh/sshd_config.d/10-hardening.conf
   sudo systemctl reload ssh
   sudo apt-get update && sudo apt-get -y upgrade && sudo apt-get -y install unattended-upgrades git
   sudo fallocate -l 4G /swapfile && sudo chmod 600 /swapfile && sudo mkswap /swapfile && sudo swapon /swapfile
   echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab
   ```
3. Install Docker Engine and the Compose plugin from Docker's official apt repository (docs.docker.com, "Install Docker Engine on Ubuntu"), then `sudo usermod -aG docker deploy && sudo systemctl enable --now docker`. The `docker` group is root-equivalent; accepted on this single-purpose VM.
4. Host firewall: keep Oracle's default iptables rules (SSH only). Do not open 80/443 in the private model. Docker-published ports bypass host firewalls, which is why the compose file binds them to `127.0.0.1`.
5. Check: `uname -m` (`aarch64`), `nproc`, `free -h`, `df -h /`, `docker version`, `docker compose version`. Record in run C (section 12).

## 4. First deployment
All commands as `deploy` in `/srv/autocommerce` (a git checkout; the compose file, `Caddyfile.staging` and the ignored env files sit at its root).

### 4.1 Code
**Owner:** add the VM's deploy public key (`ssh-keygen -t ed25519 -f ~/.ssh/github_deploy -N ""` on the VM, show `~/.ssh/github_deploy.pub`) as a read-only deploy key on the repository. Then:
```
sudo install -d -o deploy -g deploy /srv/autocommerce
GIT_SSH_COMMAND="ssh -i ~/.ssh/github_deploy" git clone git@github.com:nicklasdiener009-debug/autocommerce-ai.git /srv/autocommerce
cd /srv/autocommerce && git checkout <release-tag-or-sha>
```

### 4.2 Environment files (names only; templates in [`docs/operations/staging/`](staging/))
| File | Consumer | Variables |
|---|---|---|
| `staging.env` | backend, worker | `DATABASE_URL` (must end `?sslmode=disable`), `REDIS_URL` (`redis://:<pw>@redis:6379`), `STORE_CORS`, `ADMIN_CORS`, `AUTH_CORS`, `JWT_SECRET`, `COOKIE_SECRET`, `AUTH_MFA_ENCRYPTION_KEY`, `PII_HASH_SECRET` (random, at least 16 characters; the backend refuses to start in production without it), `MEDUSA_DISABLE_TELEMETRY`, `STRIPE_TEST_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `STOREFRONT_URL`, `TRUSTED_PROXY_HOPS=1` (Caddy is one proxy hop); optional `STATUS_RATE_LIMIT`, `START_RATE_LIMIT`, `PAYMENT_UNRECONCILED_MINUTES`; email: `MAIL_TRANSPORT`, `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_REQUIRE_TLS`, `SMTP_USER`, `SMTP_PASSWORD`, `MAIL_FROM`, `MAIL_ENV_LABEL`, `MAIL_SUPPORT_CONTACT`, `NOTIFY_OPERATOR_EMAIL`, `ORDER_LINK_SECRET` (>= 32 chars; signs the order-status link in mails) (template points SMTP at `mailpit:1025`; guest-email workstream AG-003-03) |
| `storefront.env` | storefront | `NEXT_PUBLIC_MEDUSA_BACKEND_URL` (`http://backend:9000`), `NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY`, `NEXT_TELEMETRY_DISABLED`, `TRUSTED_PROXY_HOPS=1` |
| `stripe-cli.env` | Stripe forwarder | `STRIPE_API_KEY` (TEST key only; the service refuses others) |
| `backup.env` | backup job | `RESTIC_REPOSITORY`, `RESTIC_PASSWORD`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` |
| `secrets/postgres_password`, `secrets/redis_password` | Postgres, Redis | one random value each |
| `.env` | Compose itself | `COMPOSE_FILE=docker-compose.staging.yml` (so a bare `docker compose` never touches the local-dev file), `BACKEND_IMAGE`, `STOREFRONT_IMAGE` (current release tags); no secrets |

All are ignored by git (`*.env`, `.env`, `secrets/`), `chmod 600`, owner `deploy`.

### 4.3 Generate secrets on the VM
```
cd /srv/autocommerce && umask 077 && mkdir -p secrets
openssl rand -hex 24 | tr -d '\n' > secrets/postgres_password
openssl rand -hex 24 | tr -d '\n' > secrets/redis_password
sed -e "s/REPLACE_POSTGRES_PASSWORD/$(cat secrets/postgres_password)/" \
    -e "s/REPLACE_REDIS_PASSWORD/$(cat secrets/redis_password)/" \
    docs/operations/staging/staging.env.example > staging.env
for v in JWT_SECRET COOKIE_SECRET AUTH_MFA_ENCRYPTION_KEY; do
  sed -i "s/^$v=.*/$v=$(openssl rand -hex 32)/" staging.env; done
sed -i '/^STRIPE_TEST_SECRET_KEY=/d; /^STRIPE_WEBHOOK_SECRET=/d' staging.env
cp docs/operations/staging/storefront.env.example storefront.env
```
`storefront-de.env` is the second store's shop (same image, its own key, written in 4.7).

### 4.4 Stripe TEST key (owner terminal)
The key must not pass through Remote Control or chat:
```
ssh -t deploy@<vm-ip> 'cd /srv/autocommerce && umask 077 && read -rs -p "Stripe TEST secret key: " k && echo &&
  case "$k" in sk_test_*) printf "STRIPE_TEST_SECRET_KEY=%s\n" "$k" >> staging.env && printf "STRIPE_API_KEY=%s\n" "$k" > stripe-cli.env && echo saved;; *) echo "refused: not a TEST key";; esac'
```

### 4.5 Build images (natively on the VM)
```
cd /srv/autocommerce && SHA=$(git rev-parse --short HEAD)
docker build -f apps/backend/Dockerfile -t autocommerce-backend:$SHA .
printf 'COMPOSE_FILE=docker-compose.staging.yml\nBACKEND_IMAGE=autocommerce-backend:%s\nSTOREFRONT_IMAGE=autocommerce-storefront:%s\n' $SHA $SHA > .env
```
The storefront image is built after the seed (4.7), because Next.js inlines the publishable key at build time.

### 4.6 Database, Redis, migrations
```
docker compose -f docker-compose.staging.yml up -d --wait postgres redis
docker compose -f docker-compose.staging.yml run --rm backend npx --no-install medusa db:migrate
```
Migrations are always a separate one-off step, never on container start.

### 4.7 Seed and storefront build
```
docker compose -f docker-compose.staging.yml run --rm backend npx --no-install medusa exec ./src/scripts/seed-demo.js | tee /tmp/seed.log
PK=$(grep -o 'pk_[A-Za-z0-9]*' /tmp/seed.log | head -1); rm /tmp/seed.log
sed -i "s/^NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY=.*/NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY=$PK/" storefront.env
docker build -f apps/storefront/Dockerfile --build-arg NEXT_PUBLIC_MEDUSA_BACKEND_URL=http://backend:9000 \
  --build-arg NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY=$PK -t autocommerce-storefront:$SHA .
```
To show supplier images, add `--build-arg CATALOGUE_IMAGE_HOSTS=<same list as the backend>`. Without it only the demo images are shown. A changed list needs a new image.
The seed is idempotent: a second run creates nothing and prints the same key.
The second store's shop runs from the same image: the storefront reads its backend URL and key at run time (AG-015-42, F-03). Write its env file from the key the seed printed as `store2_publishable_key=`:
```
PK2=$(sed -n 's/.*store2_publishable_key=\(pk_[A-Za-z0-9]*\).*/\1/p' /tmp/seed.log | head -1)   # before removing seed.log
sed "s/^NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY=.*/NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY=$PK2/" storefront.env > storefront-de.env && chmod 600 storefront-de.env
```
Shops: `http://localhost:8000` is the default demo store (not a registry store: orders there are invisible to order operations, finance and support). `http://localhost:8001` is the "AutoCommerce Demo DE" registry store: use it for every launch rehearsal.

### 4.8 Stripe webhook secret
```
WHSEC=$(docker compose -f docker-compose.staging.yml run --rm --no-deps --entrypoint stripe stripe-cli listen --print-secret)
case "$WHSEC" in whsec_*) printf 'STRIPE_WEBHOOK_SECRET=%s\n' "$WHSEC" >> staging.env;; *) echo "no webhook secret";; esac; unset WHSEC
```

### 4.9 Start everything
```
docker compose -f docker-compose.staging.yml --profile stripe --profile mail up -d --wait
docker compose -f docker-compose.staging.yml --profile stripe --profile mail ps
```
The `mail` profile runs only after P3-05 is approved. Admin user (security review S3-08: no password on any command line): create an **invite**, then set the password in the browser through the tunnel. In the **owner terminal**, so the email and token stay with the owner:
```
ssh -t deploy@<vm-ip> 'cd /srv/autocommerce && read -r -p "Admin email: " e &&
  docker compose run --rm backend npx --no-install medusa user -e "$e" --invite'
```
Open the printed invite link with `http://localhost:9000` as the host (for example `http://localhost:9000/app/invite?token=...`) while the tunnel (4.10) runs, and choose the password there. The token is single-use; don't paste it into chat or tickets.

### 4.10 Use it (owner)
```
ssh -N -L 8000:127.0.0.1:8000 -L 9000:127.0.0.1:9000 -L 8025:127.0.0.1:8025 deploy@<vm-ip>
```
Then open `http://localhost:8000/nl`, `http://localhost:8000/de`, admin `http://localhost:9000/app`, mail `http://localhost:8025`. Stop any local dev stack on those ports first.

## 5. Smoke test after every deploy or update
```
curl -s localhost:9000/health                                   # OK (on the VM)
curl -s -H "x-publishable-api-key: $PK" localhost:9000/store/regions   # Nederland, Deutschland
curl -s -o /dev/null -w '%{http_code}\n' localhost:8000/nl      # 200
docker compose -f docker-compose.staging.yml --profile stripe --profile mail ps   # all healthy
docker compose -f docker-compose.staging.yml logs --tail 20 stripe-cli            # "Ready!"
ls BACKUP_FAILED 2>/dev/null && echo "LAST BACKUP FAILED"; cat backup-status       # ok <time> ...
```
Then one guest TEST checkout through the tunnel (card `4242 4242 4242 4242`), and a declined card (`4000 0000 0000 0002`) that must never become paid. With the `mail` profile: the order confirmation, and any operator alert, appear in Mailpit (`http://localhost:8025`). Both are sent by the worker (S3-04).

## 6. Update procedure
1. `git fetch && git checkout <new-sha>`; note whether the release contains migrations (`git diff --stat <old>..<new> -- apps/backend/src/**/migrations`).
2. Build both images tagged with the new SHA (4.5, 4.7 build step); old images stay.
3. On-demand backup: `sh docs/operations/staging/backup.sh`.
4. Migrations with the new image: `BACKEND_IMAGE=autocommerce-backend:<new> docker compose -f docker-compose.staging.yml run --rm backend npx --no-install medusa db:migrate`.
5. Write the new tags to `.env` (keep the `COMPOSE_FILE` line), then `docker compose -f docker-compose.staging.yml --profile stripe --profile mail up -d --wait`.
6. Smoke test (section 5).

## 7. Rollback
- **No migrations in the release:** write the previous tags to `.env`, `up -d --wait`, smoke test. Minutes.
- **With migrations:** Medusa migrations are forward-only. Stop backend, worker and storefront, restore the pre-update backup into the live database (section 10, "real restore"), start the previous tags, smoke test.
- Keep the last three image tags; prune older ones: `docker image ls autocommerce-*` then `docker image rm <old>`.

## 8. Migration procedure
Always: backup first, migrate with the image of the release being deployed, never on container start, never two migrations at once. A failed migration stops the update: fix forward in a new release or roll back (section 7).

## 9. Backup procedure (Backblaze B2, P3-04)
- Tool: `pg_dump -Fc` and [restic](https://restic.net) 0.18.1 (BSD-2, free, pinned image), which encrypts on the VM before upload and deduplicates. Storage: **Backblaze B2** (owner decision P3-04, 2026-11-27) through its S3-compatible API (restic `s3:` backend).
- **What the VM script does** ([`staging/backup.sh`](staging/backup.sh), security review S3-01). Every step stops the run with `BACKUP FAILED: ...`, a journal error and a `failed` line in `/srv/autocommerce/backup-status`:
  1. It dumps to a private directory on `/dev/shm`, which is RAM, so the plaintext dump never touches disk. `pg_dump`'s own exit status is checked; no pipeline can hide a failure.
  2. It rejects a dump under `BACKUP_MIN_BYTES` (default 100000) or with fewer than `BACKUP_MIN_TABLES` (default 100) table-data entries in `pg_restore --list`. The seeded staging database has about 150 tables.
  3. It runs `restic backup` from that file, then deletes the file.
  4. It runs `restic check` on a 5 % data sample.

  The script never runs `init`, `forget` or `prune`. GUESS: the dump must fit in `/dev/shm` (half of the RAM by default, about 6 GB); staging is far below that.
- **Failure alert:** [`staging/autocommerce-backup.service`](staging/autocommerce-backup.service) has `OnFailure=` [`autocommerce-backup-failed.service`](staging/autocommerce-backup-failed.service), which writes a critical journal entry and creates `/srv/autocommerce/BACKUP_FAILED`. The next successful run removes the marker. The smoke test (section 5) and every Remote Control session check for it: `ls /srv/autocommerce/BACKUP_FAILED; cat /srv/autocommerce/backup-status`. External alerting comes with the uptime-check decision (design section 8).
- **Key scope and immutability (security review S3-02; the owner sets this up with P3-04):**
  - Two keys. The VM key is limited to the one bucket. The admin key lives only on the owner's Mac, in `backup-admin.env` (same variable names, `chmod 600`, never copied to the VM).
  - restic must be able to delete its own lock files on every run. A strictly write-only key therefore makes `restic backup` retry the lock removal over and over (restic forum, 2023). Protection comes from B2 Object Lock, not from the key alone.
  - **Backblaze B2 facts** (read 2026-11-27):
    - "First 10GB storage is always free" ([pricing](https://www.backblaze.com/cloud-storage/pricing)).
    - Sign-up says "No credit card required" ([sign-up](https://www.backblaze.com/sign-up/s3)).
    - Usage above 10 GB is billed pay-as-you-go. The staging dump is about 0.5 MB, so this is far away. The owner should also set B2's usage caps to the free amount (GUESS: available under "Caps & Alerts" in the B2 console; check at setup).
    - Object Lock: "There is no extra cost to use Object Lock" ([FAQ](https://help.backblaze.com/hc/en-us/articles/360052973274-Object-Lock-FAQs)). It can be enabled on a new or existing bucket and cannot be disabled afterwards ([Object Lock](https://www.backblaze.com/docs/cloud-storage-object-lock)). Files are protected only once a default retention period is set. That it works on a free account with no card is a GUESS; neither page says so explicitly.
  - **Owner setup in the B2 console** (with P3-04):
    1. Create a private bucket in an EU region, with **Object Lock enabled** and a **default retention of 30 days in governance mode**.
    2. Add a lifecycle rule "keep prior versions for 31 days": hidden versions are removed after their lock has ended, so storage does not grow forever.
    3. Create the **VM key**: restricted to this bucket, with only `listBuckets`, `listAllBucketNames`, `listFiles`, `readFiles`, `writeFiles` and `deleteFiles`. No `bypassGovernance`, no `write*Retentions`. restic needs `deleteFiles` for its lock files.
    4. Create the **admin key** (Mac only): the same plus `bypassGovernance`, so the owner can fix a mistake.
    5. Put the endpoint, key IDs and keys into `backup.env` (VM) and `backup-admin.env` (Mac). Never paste them into chat.
  - **Result:** with Object Lock, "Attempts to delete the file or make any changes to it before the set date will fail". Someone who takes over the VM can hide files or add junk but cannot destroy a backup version younger than 30 days, and hidden versions can be restored in the B2 console. GUESS: restic's lock-file deletes over the S3 API become B2 "hide" markers and succeed under the lock (a restic maintainer reported hiding locked files "seems to work", restic forum). Verify this in the first real backup: it must exit 0 with no lock errors.
- **Owner steps from the Mac** ([`staging/prune-from-mac.sh`](staging/prune-from-mac.sh), Docker on the Mac, admin key):
  - Once, before the VM's first backup: `sh prune-from-mac.sh init`.
  - Monthly: `sh prune-from-mac.sh prune`. It runs `unlock`, then `forget --keep-within 35d --keep-weekly 8 --prune --max-unused unlimited` (deletes only fully unused packs, never repacks young ones), then `check`. Keeping 35 days means it never asks to delete anything still inside the 30-day Object Lock. GUESS: prune also replaces `index/` files that may still be locked; on B2 those deletes become hide markers and the old versions expire through the lifecycle rule. Verify this in the first prune.
- **Install the nightly timer** (03:00 Europe/Amsterdam):
  - Copy [`staging/autocommerce-backup.service`](staging/autocommerce-backup.service), [`staging/autocommerce-backup-failed.service`](staging/autocommerce-backup-failed.service) and [`staging/autocommerce-backup.timer`](staging/autocommerce-backup.timer) to `/etc/systemd/system/`.
  - Then run `sudo systemctl daemon-reload && sudo systemctl enable --now autocommerce-backup.timer`.
  - Check with `systemctl list-timers autocommerce-backup.timer` and `journalctl -u autocommerce-backup`.
- `RESTIC_PASSWORD` is the only way to read the backups: the owner keeps a copy in their password manager.
- Redis is not backed up off-site (events, locks, workflow state; rebuildable). Carts and orders live in Postgres.
- OCI boot volume backups (five free) before OS upgrades, as a second layer.

## 10. Restore procedure
- **Drill (monthly, and before go-live of anything real):** `sh docs/operations/staging/restore-drill.sh [snapshot]` restores into a throwaway Postgres container with no network and **fails** unless `pg_restore` succeeds, at least `DRILL_MIN_TABLES` (default 100) tables come back and at least one product exists. It prints table, product and order counts. Compare them with the live counts. A backup that was never restored counts as missing.
- **Real restore** (data loss, failed migration): `restic snapshots` to pick one; stop `backend worker storefront stripe-cli`; `docker compose -f docker-compose.staging.yml exec -T postgres dropdb -U autocommerce autocommerce`, then `... exec -T postgres createdb -U autocommerce autocommerce`; then stream the dump in with the same restic container as `restore-drill.sh` (`docker run --rm -i --env-file ./backup.env restic/restic:0.18.1@sha256:... dump <snapshot> autocommerce.dump | docker compose -f docker-compose.staging.yml exec -T postgres pg_restore -U autocommerce -d autocommerce --no-owner --exit-on-error`); start the release matching the snapshot; smoke test. Deleting the live database needs CEO confirmation and, outside staging, the owner.
- **Lost VM** (reclaimed or broken): new VM (section 3), deploy (section 4) without the seed, real restore, smoke test.

## 11. Troubleshooting (staging-specific)
General journeys: [troubleshooting.md](troubleshooting.md).
| Symptom | Check | Fix |
|---|---|---|
| `migrate` or backend: "SSL configuration issue" | `DATABASE_URL` | append `?sslmode=disable` |
| Backend `NOAUTH` / Redis errors | `REDIS_URL` has `:<password>@` matching `secrets/redis_password` | regenerate `staging.env` line |
| Storefront healthy but empty shop | publishable key built into the image | rebuild storefront after the seed (4.7) |
| Payments stay pending | `logs stripe-cli` shows `Ready!` and `--> checkout.session.completed` / `<-- [200]` | `STRIPE_WEBHOOK_SECRET` must come from `--print-secret` with the same key; restart backend and worker after changing it |
| `stripe-cli` exits "refusing a non-TEST Stripe key" | `stripe-cli.env` | TEST key only, by design |
| Tunnel: "address already in use" on the Mac | local dev stack or another container | stop it, or map other local ports (`-L 18000:127.0.0.1:8000`) and use the same ports in `STORE_CORS`/`STOREFRONT_URL` |
| Container restarts / OOM | `docker inspect -f '{{.RestartCount}} {{.State.OOMKilled}}' <c>`, `docker stats` | raise that service's `mem_limit` within the 12 GB budget |
| Disk full | `df -h`, `docker system df` | prune old image tags (section 7); logs rotate at 5 x 10 MB per container |
| VM gone or stopped by Oracle | OCI console | section 10, "Lost VM" |

### Revoking an order-status link (AG-015-44)
A signed order-status link (`ORDER_LINK_SECRET`, 90 days) cannot be revoked for one order: it is not stored. To invalidate a leaked link, rotate `ORDER_LINK_SECRET`; that kills every outstanding link (customers then use display id + e-mail). The link is not kept in the saved notification row after sending.

## 12. Oracle Ampere run C (A4, closes R-014)
Only after the CEO confirms owner approval and access. Run through Remote Control on the owner's Mac (`ssh deploy@<vm-ip> ...`), record each result and time in [arm-compatibility.md](arm-compatibility.md) as run C:
1. Host facts: `uname -m`, `lscpu | grep -E 'Model name|^CPU\(s\)'`, `getconf PAGESIZE`, `free -h`, `df -h /`, `docker version`, `docker compose version`, `cat /etc/os-release`.
2. Image builds (4.5, 4.7) with `time`, image sizes (`docker image ls`).
3. `docker compose config -q`, migrations, seed twice (idempotency), Redis `PONG` with the password, all services `healthy`.
4. Catalogue: regions and 7 published products for Nederland and Deutschland; draft hidden.
5. Guest journey through the tunnel: browse NL and DE, cart, TEST checkout (paid, cancelled, declined never paid), order confirmation page, webhook `200` in `logs stripe-cli`.
6. `docker stats --no-stream` idle and after the journey; `RestartCount` 0 for all.
6a. Forwarded-IP check (PR #34, CEO request): the storefront must pass a single-entry `X-Forwarded-For` to the backend, and Next must not append Caddy's peer IP to it. Send two requests through the tunnel that start a checkout or look up an order status, with a temporary debug log of the forwarded IP on the backend. Both must log the same single client address, not a list ending in Caddy's container IP. Then remove the temporary log and confirm the rate limit counts per client.
7. Backup + restore drill (once P3-04 is set up).
R-014 closes only when steps 1 to 6 pass on the A1 VM and the CEO has checked the evidence.

## 13. Evidence: cloud smoke run (amd64, 2026-11-27)
Cloud session, x86_64, Docker 29.9.3, Compose 5.7.1, images built from main at 1780aae with this branch's compose and Caddy files; Stripe values were non-working placeholders (the cloud blocks api.stripe.com).
| Check | Result |
|---|---|
| `docker compose config -q` (default and `--profile stripe --profile mail`) | pass |
| Backend / storefront image build | pass / pass (storefront rebuild with key: 50 s) |
| `medusa db:migrate` | "Migration scripts completed" (24 s incl. Postgres start) |
| Seed run 1 / run 2 | created store data and 8 products / `created={}`, same publishable key |
| `up -d --wait` | all 7 services `healthy` in 43 s (postgres, redis, backend, worker, storefront, caddy, mailpit) |
| Through Caddy on 127.0.0.1 | `/health` `OK`; `/app` 200; regions Nederland/Deutschland (eur); 7 products for Nederland; storefront `/`, `/nl`, `/de` 200; mail UI 200 |
| Headers | `X-Content-Type-Options`, `Referrer-Policy`, `X-Robots-Tag: noindex`, one `X-Frame-Options`, no `Server` |
| Guest cart (DE) | 2 x demo-mug, total 25.90 EUR; direct `/store/carts/:id/complete` 404 (store block kept) |
| Published ports | only Caddy, all on `127.0.0.1` (8000, 9000, 8025); Postgres and Redis none |
| Network isolation | storefront: no internet, cannot even resolve `postgres`; Redis: no internet, `NOAUTH` without password |
| Users | backend, worker, storefront uid 1000; caddy, mailpit uid 65534; redis-server as `redis` |
| Crash recovery | `kill -9` of the backend process: restarted (`RestartCount` 1), `healthy`, `/health` OK |
| Stripe forwarder guard | `sk_live_...` refused, exit 1; `sk_test_...` passes the guard (then fails on the blocked network, expected) |
| Logs | Medusa and Caddy log JSON lines; Docker rotation 5 x 10 MB; Caddy request log in tmpfs `/var/log/caddy` (14 days, see data-retention.md) |
| Backup / restore drill (local restic repo) | backup + `restic check` "no errors" (6 s); drill restored `products=8 orders=0`, matching live (7 s) |
| Idle memory | backend 218 MiB, worker 188 MiB, storefront 67 MiB, postgres 81 MiB, caddy 11 MiB, mailpit 8 MiB, redis 5 MiB |
Security-review fixes, re-run 2026-11-27 09:20-09:26 UTC with the backend image from main at cc8ec51 (includes guest order emails), local restic repo:
| Check | Result |
|---|---|
| S3-04: worker networks | `data`, `egress`, `mail`; nodemailer send from the worker to `mailpit:1025`: `250 ... queued`, visible in the Mailpit API (1 message) |
| T1: VM backup before `init` | exit 1, `BACKUP FAILED: restic repository unreachable or not initialised` |
| T2: happy path | `backup ok ... bytes=471896 tables=154`; 1 snapshot |
| T3: Postgres stopped | exit 1, `BACKUP FAILED: pg_dump exited non-zero`; still 1 snapshot (none added) |
| T4 / T5: size / table floor raised | exit 1, `dump too small` / `dump has 154 table-data entries < 9999`; no snapshot added |
| No dump left in `/dev/shm` | 0 files |
| T6: drill, good snapshot | `tables=154 products=8 orders=0`, `restore drill ok` |
| T7: drill, corrupt snapshot | exit 1, `RESTORE DRILL FAILED: pg_restore exited non-zero` |
| T8: drill, schema-only snapshot | exit 1, `RESTORE DRILL FAILED: no products restored` |
| T9: `prune-from-mac.sh prune` | "keep 8 weekly snapshots and all snapshots within 35d", `no errors were found` |
Not tested: B2 Object Lock or a scoped B2 key (no B2 account yet; P3-04 chose B2, P3-01 is "not now"); the `OnFailure=` unit (no systemd in the cloud session).

Not run here: Stripe TEST checkout and webhook delivery (blocked network; covered by the CI E2E job), the real backup provider, anything on Arm or on Oracle.

## Change log
- 2026-11-27 PROMPT-003 AG-003-01: created. Private access model, prerequisite audit, deploy/update/backup/restore/rollback procedures, run C plan, cloud smoke evidence.
- 2026-11-27 PROMPT-003 AG-003-01: backups switched from R2 to Backblaze B2 (P3-04): S3 endpoint, key scopes, Object Lock 30 days governance, lifecycle rule.
- 2026-11-27 PROMPT-003 AG-003-01: run C step 6a (X-Forwarded-For check) added.
- 2026-11-27 PROMPT-003 AG-003-01: security review fixes. S3-01: backup fails loudly, dump size and table checks, OnFailure marker, drill assertions. S3-02: no delete on the VM, bucket lock, owner-run prune. S3-04: worker on the mail network. S3-08: admin invite instead of a password argument. S3-09: unfiltered egress accepted for staging.

## Publishing a product on staging (AG-015-42)
No product reaches a store by itself: it needs a supplier, an import, validation, a launch package and two approvals by **two different admin users** (four eyes stay on). Rehearse it with the synthetic feed:
```
# two admins (throwaway passwords), once
docker compose run --rm backend npx --no-install medusa user -e owner-a@staging.test -p <password-a>
docker compose run --rm backend npx --no-install medusa user -e owner-b@staging.test -p <password-b>
ADMIN_A_EMAIL=owner-a@staging.test ADMIN_A_PASSWORD=... ADMIN_B_EMAIL=owner-b@staging.test ADMIN_B_PASSWORD=... \
  scripts/ops/rehearse_publish.py --store-id <acstore_...> --shop-key <store2 pk_...>
```
The script stops twice with the exact command to run: (1) the lifecycle and research CLIs after the import (`medusa exec ./src/scripts/lifecycle-backfill.js`, `research-generate.js`, `research-score.js`), (2) after the store's first price, `restart_required` is cleared by stopping backend and worker, running `STORE_IDS=<acstore_...> medusa exec ./src/scripts/store-restarted.js`, and starting them again. Run the script again after each. Details of what each step checks: [launch-rehearsal.md](launch-rehearsal.md).

## Go-live preflight (AG-015-22)

Before the first real start, run `python3 -I scripts/ops/preflight.py <env-file>`. It checks every secret and switch the backend needs (missing or weak secrets under 32 characters, live Stripe keys, CORS and URL schemes, job switches), lists which scheduled jobs would run, and never prints a value. Exit 1 means at least one BLOCK. A live Stripe key stays a BLOCK unless the owner approved it and `--owner-approved-live` is passed. Keep its `SPECS` table in step with the backend (a unit test fails when main reads an unlisted variable). On the staging stack add `--staging`: NODE_ENV and MEDUSA_WORKER_MODE are provided by the image and compose, and `http://localhost` origins are a WARN; every secret, Stripe and mail check stays strict (AG-015-42, F-02).
