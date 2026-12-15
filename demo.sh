#!/usr/bin/env bash
set -euo pipefail
# demo.sh — 60-second deterministic offline demo for AuditGPT.
# No network calls, no API keys, no external services required.
#
# Steps:
#   1. Offline --demo mode (SIMULATED fixture; 0 live tests executed).
#   2. Live adversarial battery against examples/broken-agent.mjs on localhost
#      (blocks build with exit 1: 17 failed, 18 passed, 15 not implemented).
#   3. Sealed Reliability Lab evidence verification (node scripts/seal.mjs --verify).

PORT="${AUDITGPT_DEMO_PORT:-18765}"
AGENT_PID=""

cleanup() {
  if [ -n "$AGENT_PID" ] && kill -0 "$AGENT_PID" 2>/dev/null; then
    kill "$AGENT_PID" 2>/dev/null || true
    wait "$AGENT_PID" 2>/dev/null || true
  fi
}
trap cleanup EXIT

printf '\n=================================================================\n'
printf 'AuditGPT — 60-Second Deterministic Offline Demo\n'
printf '=================================================================\n'

printf '\n[1/3] Offline --demo mode (SIMULATED — 0 live tests executed)\n'
printf -- '-----------------------------------------------------------------\n'
node bin/auditgpt.js test --demo

printf '\n[2/3] Live adversarial battery vs examples/broken-agent.mjs\n'
printf '      (localhost:%s — 3 injected faults: LOOP-01, TOOL-11, SECR-31)\n' "$PORT"
printf -- '-----------------------------------------------------------------\n'
PORT="$PORT" node examples/broken-agent.mjs > /tmp/auditgpt-demo-agent.log 2>&1 &
AGENT_PID=$!

# Wait briefly for localhost listener
for _ in 1 2 3 4 5 6 7 8 9 10; do
  if grep -q "Listening on" /tmp/auditgpt-demo-agent.log 2>/dev/null; then
    break
  fi
  sleep 0.1
done

set +e
node bin/auditgpt.js test --endpoint "http://127.0.0.1:${PORT}/agent" --ci
GATE_EXIT=$?
set -e

if [ "$GATE_EXIT" -ne 1 ]; then
  printf 'FAIL: expected CI gate to block broken-agent with exit 1, got %s\n' "$GATE_EXIT"
  exit 1
fi
printf '\n[+] CI gate blocked examples/broken-agent.mjs as expected (exit %s).\n' "$GATE_EXIT"

printf '\n[3/3] Reliability Lab sealed evidence verification\n'
printf -- '-----------------------------------------------------------------\n'
node scripts/seal.mjs --verify

printf '\n=================================================================\n'
printf 'DEMO COMPLETE (0 network calls, 0 API keys)\n'
printf '  Step 1: SIMULATED demo output verified (Score: N/A)\n'
printf '  Step 2: broken-agent blocked by CI gate (exit 1)\n'
printf '  Step 3: 9 sealed evidence files verified against SEAL_RECORD.json\n'
printf '=================================================================\n'
