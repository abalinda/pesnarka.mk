#!/usr/bin/env bash
# Alternative bulk upload via rclone (S3-compatible API).
# Configure a remote first, e.g.:
#   rclone config
#   # name: r2
#   # type: s3
#   # provider: Cloudflare
#   # access_key_id / secret_access_key from R2 API tokens
#   # endpoint: https://<ACCOUNT_ID>.r2.cloudflarestorage.com
set -euo pipefail
cd "$(dirname "$0")/.."

REMOTE="${RCLONE_REMOTE:-r2}"
BUCKET="${R2_BUCKET:-pesnimk-pdfs}"
DEST="${REMOTE}:${BUCKET}/public"

echo "Syncing pdf/ -> ${DEST}/"
rclone sync pdf/ "${DEST}/" \
  --include '*.pdf' \
  --s3-no-check-bucket \
  --progress

echo "Done. Verify with: bash scripts/verify_pdfs.sh"
