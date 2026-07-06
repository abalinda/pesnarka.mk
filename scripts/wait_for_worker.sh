#!/usr/bin/env bash
# Ping Worker health endpoint until it responds OK or timeout.
set -u

URL="${1:-https://pesnimk-api.pesnarka.workers.dev/api/health}"
INTERVAL="${INTERVAL:-10}"
TIMEOUT_MINUTES="${TIMEOUT_MINUTES:-30}"
MAX_ATTEMPTS=$((TIMEOUT_MINUTES * 60 / INTERVAL))

echo "Watching: $URL"
echo "Every ${INTERVAL}s, up to ${TIMEOUT_MINUTES} min (${MAX_ATTEMPTS} attempts)"
echo "---"

attempt=0
while [ "$attempt" -lt "$MAX_ATTEMPTS" ]; do
  attempt=$((attempt + 1))
  ts="$(date '+%Y-%m-%d %H:%M:%S')"
  response="$(curl -sS -m 15 -w '\n%{http_code}' "$URL" 2>&1)" || true
  http_code="$(echo "$response" | tail -1)"
  body="$(echo "$response" | sed '$d')"

  if [ "$http_code" = "200" ] && echo "$body" | grep -q '"ok"[[:space:]]*:[[:space:]]*true'; then
    echo "[$ts] attempt $attempt/$MAX_ATTEMPTS — OK (HTTP $http_code) $body"
    echo "---"
    echo "Worker is up."
    exit 0
  fi

  echo "[$ts] attempt $attempt/$MAX_ATTEMPTS — waiting (HTTP ${http_code:-?}) ${body:-curl failed}"
  sleep "$INTERVAL"
done

echo "---"
echo "Timed out after ${TIMEOUT_MINUTES} minutes. Worker not healthy yet."
exit 1
