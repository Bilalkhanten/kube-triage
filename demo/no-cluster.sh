#!/usr/bin/env bash
# Try kube-triage with no cluster: a read-only Prometheus test double stands in for the real one.
# Needs the CLI built (pnpm build). Exits non-zero if the expected causes are missing.
set -euo pipefail
cd "$(dirname "$0")/.."

PORT="${PORT:-19090}"
node demo/fake-prometheus.mjs "$PORT" >/dev/null &
FAKE=$!
trap 'kill $FAKE 2>/dev/null || true' EXIT

for _ in $(seq 1 50); do
  curl -fs "http://127.0.0.1:$PORT/api/v1/alerts" >/dev/null && break
  sleep 0.1
done

out="$(PROMETHEUS_URL="http://127.0.0.1:$PORT" node packages/cli/dist/bin.js investigate \
  -n shop -s checkout --no-kubernetes --runbooks ./runbooks --since 30m --no-color)"
printf '%s\n' "$out"

for want in "Container is running out of memory" "Container is crash looping" "CPU is being throttled"; do
  grep -q "$want" <<<"$out" || { echo "missing expected cause: $want" >&2; exit 1; }
done
echo "no-cluster quickstart ok"
