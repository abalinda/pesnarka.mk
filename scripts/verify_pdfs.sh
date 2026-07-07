#!/usr/bin/env bash
# Verify a sample of PDFs are reachable at the configured R2 public base URL.
# Samples filenames from index.json so it works even without a local pdf/ folder.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

CONFIG="site.config.json"
INDEX="index.json"
SAMPLE_SIZE="${SAMPLE_SIZE:-8}"

if [ ! -f "$CONFIG" ]; then
  echo "Missing $CONFIG"
  exit 1
fi
if [ ! -f "$INDEX" ]; then
  echo "Missing $INDEX"
  exit 1
fi

BASE=$(python3 -c "import json; print(json.load(open('$CONFIG'))['pdfBaseUrl'].rstrip('/') + '/')")
SAMPLE=$(python3 -c "
import json, random
songs = json.load(open('$INDEX'))
files = [s['f'] for s in songs if not s.get('m')]
random.seed(42)
for f in random.sample(files, min($SAMPLE_SIZE, len(files))):
    print(f)
")

echo "Checking PDFs at ${BASE}"
ok=0
fail=0
while IFS= read -r f; do
  [ -z "$f" ] && continue
  code=$(curl -s -o /dev/null -m 15 -w "%{http_code}" -L "${BASE}${f}")
  if [ "$code" = "200" ]; then
    echo "OK   ${f} (${code})"
    ok=$((ok + 1))
  else
    echo "FAIL ${f} (${code})"
    fail=$((fail + 1))
  fi
done <<< "$SAMPLE"

echo "${ok} ok, ${fail} failed"
[ "$fail" -eq 0 ]
