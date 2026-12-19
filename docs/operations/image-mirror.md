Status: Draft (B169-11)
Owner: operations

# Supplier image mirror: serving, backup, backfill

Visitors never load an image from a supplier host (GDPR, DEC supplier-images). The catalogue import fetches each image once ([code](../../apps/backend/src/lib/image-mirror/index.ts)), re-encodes it with `sharp` to `<sha256>-480.webp` and `<sha256>-1200.webp`, and stores the product URL as `/static/mirror/<name>`. A failed mirror leaves the product without that image; the supplier URL is never kept (also on re-import, IR-203).

## Serving

| Item | Value |
|---|---|
| Written by | backend and worker containers into `IMAGE_MIRROR_DIR` (default `/app/static/mirror`), named volume `mirror-data` ([compose](../../docker-compose.staging.yml)) |
| Served by | Caddy on the storefront port, `handle /static/mirror/*`, volume mounted read-only at `/srv/static/mirror` ([Caddyfile.staging](../../Caddyfile.staging)) |
| URL | `/static/mirror/<64 hex>-<480 or 1200>.webp`, same origin as the shop; the storefront accepts only this exact shape ([catalogue-image.ts](../../apps/storefront/lib/catalogue-image.ts)) and renders it unoptimised (already sized) |
| Cache | `public, max-age=31536000, immutable`: names are content hashes, a file never changes |
| Env | `IMAGE_MIRROR_SOURCE_HOSTS` (hosts we may download from, import time only), `IMAGE_MIRROR_DIR`, `IMAGE_MIRROR_BASE_URL` (default `/static/mirror`) |
| Public TLS mode | the same handle block goes into the public site block; a CDN in front may cache by URL |

`sharp` is pinned at `0.35.6` in `apps/backend/package.json` and `pnpm-lock.yaml`, is in `onlyBuiltDependencies`, and the production image (`node:26.13.1-bookworm-slim`, glibc) installs the `linux-x64`/`linux-arm64` prebuilt binaries through `pnpm deploy --prod`. Licences: sharp Apache-2.0; the bundled libvips (`@img/sharp-libvips-*`) LGPL-3.0-or-later, dynamically linked prebuilt binary, unmodified: fine for a closed service, keep the notice in the dependency licence report. Verify in the built image: `docker run --rm autocommerce-backend node -e "require('sharp')"`.

## Size budget

GUESS from typical product photos: the two WebP sizes together are 40 to 200 KB per image. At 5 images per product that is up to 1 MB per product: 1,000 products about 1 GB. Budget: 2 GB for the volume at launch; check `du -sh` of the volume in the weekly ops check and decide a larger disk before it passes 80%. The import caps input at 5 MiB and 40 megapixels.

## Backup and restore drill

The files are derived data: each is the re-encoded copy of a supplier image, named by the hash of its content, and `image-mirror:backfill` or a re-import rebuilds them. They are therefore **not** in the nightly restic backup (database dump only, [backup-restore.md](backup-restore.md)). Consequences, to be checked in the restore drill (B160-04):

1. After restoring the database onto a server with an empty `mirror-data` volume, products point at files that do not exist. Run the re-import for each supplier source, or restore the volume from a snapshot if the owner chooses to back it up (add `restic backup` of the volume to `staging/backup.sh`; a decision, not done).
2. Danger: a supplier that removed an image since the import cannot be re-fetched. Accept (product shows no image) or back up the volume. Recommendation: back up the volume once it holds more than a few hundred files.
3. Check after restore: `curl -sI https://<shop>/static/mirror/<a name from the database>` returns 200.

## Backfill of existing products

Products imported before the mirror still hold supplier URLs.

```
pnpm --filter @autocommerce/backend image-mirror:backfill                       # dry run (default): counts only
IMAGE_MIRROR_BACKFILL_APPLY=1 pnpm --filter @autocommerce/backend image-mirror:backfill   # writes
IMAGE_MIRROR_BACKFILL_LIMIT=20 ...                                                # first 20 products
```

Idempotent (our own URLs are skipped), rate limited to 120 requests per minute with 2 concurrent, one product's failure never stops the run. A product whose image cannot be mirrored loses that image; it never keeps the supplier URL. Output: one line of counts (`scanned`, `already_mirrored`, `to_mirror`, `updated`, `emptied`, `failed_images`, `errors`). Run the dry run first and keep the line in the launch report. Code: [backfill.ts](../../apps/backend/src/lib/image-mirror/backfill.ts).

## Test

`apps/storefront/e2e/no-foreign-images.spec.ts` scans the rendered pages (market chooser, catalogue, product, cart, sitemap) and the product feed for any image on a foreign host.

## Re-import behaviour

Stored images are our own copies, so change detection compares a fingerprint of the feed's image URLs (`metadata.ac_import.images_src`, sha256) instead. An unchanged feed is not fetched again. A product without it (imported before the mirror) is compared by URL and is mirrored on its next import. Relative paths such as `/demo/x.svg` are ours and are kept as they are. Known limit: if a download fails, the product keeps no image until the supplier changes the image URL (or the fingerprint is cleared by an operator); a retry-failed option is a follow-up.
