#!/usr/bin/env bash
# One-time Cloudflare provisioning for pesnimk storage + API.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT/worker"

if command -v wrangler >/dev/null 2>&1; then
  WRANGLER=(wrangler)
elif [ -x "./node_modules/.bin/wrangler" ]; then
  WRANGLER=("./node_modules/.bin/wrangler")
else
  echo "wrangler not found. Run: npm install"
  exit 1
fi

echo "==> Creating R2 bucket (ignored if exists)"
"${WRANGLER[@]}" r2 bucket create pesnimk-pdfs || true

echo "==> Creating D1 database (copy database_id into wrangler.toml)"
"${WRANGLER[@]}" d1 create pesnimk-songs || true

echo "==> Applying schema (remote)"
"${WRANGLER[@]}" d1 execute pesnimk-songs --remote --file=schema.sql || {
  echo "If execute failed, set database_id in wrangler.toml first (see 'wrangler d1 create' output above)."
  exit 1
}

echo ""
echo "Next steps:"
echo "  1. Enable public access on bucket pesnimk-pdfs (R2 dashboard -> Settings -> Public access)"
echo "  2. Copy .env.local.example to .env.local at repo root and fill in R2/Turnstile values"
echo "  3. wrangler secret put TURNSTILE_SECRET_KEY"
echo "  4. wrangler secret put ADMIN_SECRET"
echo "  5. python3 ../scripts/apply_env_config.py   # syncs .env.local -> site.config.json + wrangler.toml"
echo "  6. npm install && npm run deploy"
echo "  7. python3 ../scripts/upload_pdfs_s3.py   # or upload_pdfs.sh / upload_pdfs_rclone.sh"
echo "  8. python3 ../scripts/generate_import_sql.py && npm run db:import"
echo "  9. python3 ../build_html.py && bash ../scripts/verify_pdfs.sh"
