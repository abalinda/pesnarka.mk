#!/usr/bin/env bash
# Bulk-upload local pdf/*.pdf into R2 under public/
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

BUCKET="${R2_BUCKET:-pesnimk-pdfs}"
PREFIX="${R2_PREFIX:-public}"
PARALLEL="${UPLOAD_PARALLEL:-8}"

if command -v wrangler >/dev/null 2>&1; then
  WRANGLER=(wrangler)
elif [ -x "$ROOT/worker/node_modules/.bin/wrangler" ]; then
  WRANGLER=("$ROOT/worker/node_modules/.bin/wrangler")
else
  echo "wrangler not found. Run: cd worker && npm install"
  exit 1
fi

if [ ! -d pdf ]; then
  echo "pdf/ directory not found."
  exit 1
fi

count=0
fail=0

upload_one() {
  local f="$1"
  local key="${PREFIX}/${f}"
  if "${WRANGLER[@]}" r2 object put "${BUCKET}/${key}" --file="pdf/${f}" --content-type=application/pdf 2>/dev/null; then
    echo "OK   ${f}"
  else
    echo "FAIL ${f}" >&2
    return 1
  fi
}
export -f upload_one
export BUCKET PREFIX

echo "Uploading PDFs to r2://${BUCKET}/${PREFIX}/ (parallel=${PARALLEL})"

while IFS= read -r -d '' f; do
  count=$((count + 1))
  printf '%s\0' "$(basename "$f")"
done < <(find pdf -maxdepth 1 -type f -name '*.pdf' -print0) | \
  xargs -0 -P "$PARALLEL" -I{} bash -c 'upload_one "$@" || exit 1' _ {} || fail=1

echo "Done. Uploaded ${count} files."
if [ "$fail" -ne 0 ]; then
  echo "Some uploads failed."
  exit 1
fi
