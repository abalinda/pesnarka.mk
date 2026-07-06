#!/bin/bash
# Resumable parallel download of song PDFs from pelister.org.
# Use this to bootstrap a local pdf/ folder before uploading to R2:
#   bash download.sh && bash scripts/upload_pdfs.sh
cd "$(dirname "$0")"
mkdir -p pdf
BASE="https://www.pelister.org/folklore/songs/pdf"

download_one() {
  f="$1"
  out="pdf/$f"
  if [ -s "$out" ] && head -c4 "$out" | grep -q '%PDF'; then
    return 0
  fi
  curl -sL --max-time 60 --retry 2 "$BASE/$f" -o "$out"
  if [ -s "$out" ] && head -c4 "$out" | grep -q '%PDF'; then
    echo "OK   $f"
  else
    echo "FAIL $f"
  fi
}
export -f download_one
export BASE

cat pdf_list.txt | xargs -P 10 -I{} bash -c 'download_one "$@"' _ {} > download_progress.log 2>&1
echo "DONE $(grep -c '^OK' download_progress.log) ok, $(grep -c '^FAIL' download_progress.log) failed" >> download_progress.log
echo "Upload to R2 when ready: bash scripts/upload_pdfs.sh"
