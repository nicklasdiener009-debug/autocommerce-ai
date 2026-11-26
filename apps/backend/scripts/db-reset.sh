#!/bin/sh
# Local demo reset: drop the public schema, migrate, seed (first-shopping-journey.md section 3).
# Refuses to run against anything but a local database. Deletes ALL local data.
set -eu
cd "$(dirname "$0")/.."
if [ -f .env ]; then
  set -a; . ./.env; set +a
fi
: "${DATABASE_URL:?DATABASE_URL is not set}"
case "$DATABASE_URL" in
  *@127.0.0.1:*|*@127.0.0.1/*|*@localhost:*|*@localhost/*) ;;
  *) echo "db:reset only runs against a local database (127.0.0.1 or localhost)" >&2; exit 1 ;;
esac
if [ "${NODE_ENV:-development}" = "production" ]; then
  echo "db:reset refuses to run with NODE_ENV=production" >&2; exit 1
fi
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -q -c "DROP SCHEMA public CASCADE; CREATE SCHEMA public;"
npx medusa db:migrate
npx medusa exec ./src/scripts/seed-demo.ts
