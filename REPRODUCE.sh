#!/usr/bin/env bash
set -euo pipefail
# REPRODUCE.sh — end-to-end reproduction of the sealed lab evidence.
#
# Run from the repository root: ./REPRODUCE.sh
# Requires: Node >= 18, npm install + npm run build done, PostgreSQL 16
# reachable in the pinned local shape (PG 16.x, user postgres, db
# auditgpt_lab, port 5432), receiptd ABSENT (the measured local/CI shape).
#
# Step 10 is the AUDITGPT_LAB_PGUSER unset fail-fast rehearsal: the strict
# entry (test/lab/critical.mjs) must refuse to run any test when the PG
# identity is not pinned. CI asserts the same behavior before its first test.

EXPECTED_ORIGIN="https://github.com/NickAltstein/auditgpt.git"

step() { printf '\n=== step %s: %s ===\n' "$1" "$2"; }

# --- step 1: git assertions (root + origin), no staging here ---------------
step 1 "git assertions: repo root and origin URL"
REPO_ROOT="$(git -C "$PWD" rev-parse --show-toplevel)"
[ "$REPO_ROOT" = "$PWD" ] || { echo "MISMATCH: cwd is not the repo root ($REPO_ROOT)"; exit 1; }
ORIGIN_URL="$(git -C "$PWD" remote get-url origin)"
[ "$ORIGIN_URL" = "$EXPECTED_ORIGIN" ] || { echo "MISMATCH: origin is $ORIGIN_URL"; exit 1; }
echo "ok: root=$REPO_ROOT origin=$ORIGIN_URL"

# --- step 2: build ----------------------------------------------------------
step 2 "build CLI and lab bundles"
npm run build > /tmp/reproduce-build.log 2>&1
echo "ok: build completed (exit 0)"

# --- step 3: discipline lint -------------------------------------------------
step 3 "discipline lint (pipefail, truncation pipes, yaml pipes, label styles)"
node verify/discipline.mjs
echo "ok: discipline clean"

# --- step 4: strict suite with pinned PG identity ---------------------------
step 4 "strict test suite (npm run test:lab), receiptd-absent shape"
echo "expected: 50 tests, 49 pass, 0 fail, 1 skipped (receiptd interop cross-check)"
npm run test:lab > /tmp/reproduce-suite.log 2>&1
grep -E "^ℹ (tests|pass|fail|skipped)" /tmp/reproduce-suite.log
echo "ok: strict suite green with the dev escape refused"

# --- step 5: negative directions (four quadrants) ----------------------------
step 5 "negative-direction quadrants (receiptd-absent x pg present/absent)"
echo "expected: measurable quadrants match recorded expectations; both-absent fail=2"
node scripts/negative-directions.mjs --quiet
echo "ok: negative directions asserted"

# --- step 6: manifest count equality, re-asserted ----------------------------
step 6 "sealed-suite manifest: entries.length == suite.total, re-asserted fresh"
node scripts/build-manifest.mjs --check --quiet
echo "ok: manifest equality holds"

# --- step 7: seal record verification ----------------------------------------
step 7 "chain of trust: artifact hashes against SEAL_RECORD.json"
node scripts/seal.mjs --verify
echo "ok: seal verified"

# --- step 8: evidence-source authority ---------------------------------------
step 8 "evidence source: committed bundle is authoritative; seal dir derived-only"
[ -f lab-results/run-20261213042718/manifest.json ] || { echo "FAIL: authoritative run bundle missing"; exit 1; }
[ -d lab-results/seal ] || { echo "FAIL: seal dir missing"; exit 1; }
# The seal dir must contain only derived records (no copies of run evidence).
if ls lab-results/seal/receipts.jsonl lab-results/seal/trials.jsonl > /dev/null 2>&1; then
  echo "FAIL: seal dir contains copies of run evidence — the bundle is authoritative, seal holds records only"; exit 1
fi
echo "ok: authoritative bundle present; seal dir holds records only"

# --- step 9: escape-hatch refusal (exit 8) ------------------------------------
step 9 "dev escape hatch: test:lab refuses AUDITGPT_LAB_DEV_SKIP_CRITICAL (exit 8)"
if AUDITGPT_LAB_DEV_SKIP_CRITICAL=1 npm run test:lab > /tmp/reproduce-escape.log 2>&1; then
  echo "FAIL: test:lab ran with the dev escape set — the only green is the honest green"; exit 1
fi
grep -q "REFUSED (exit 8)" /tmp/reproduce-escape.log || { echo "FAIL: refusal message missing"; exit 1; }
echo "ok: refused with exit 8 and a named message"

# --- step 10: PGUSER-unset fail-fast rehearsal --------------------------------
step 10 "AUDITGPT_LAB_PGUSER unset must fail fast (exit 9) before any test"
if env -u AUDITGPT_LAB_PGUSER npm run test:lab > /tmp/reproduce-pguser.log 2>&1; then
  echo "FAIL: strict entry ran without a pinned PG identity"; exit 1
fi
grep -q "FAIL-FAST (exit 9): AUDITGPT_LAB_PGUSER is unset" /tmp/reproduce-pguser.log || { echo "FAIL: fail-fast message missing"; exit 1; }
echo "ok: failed fast with exit 9 before any test ran"

printf '\nREPRODUCTION COMPLETE: all 10 steps passed.\n'
printf 'Transport note: push, PR, CI runs, and attestation publication remain owner actions.\n'
printf 'This round captured the exact push failure: lab-results/seal/PUSH_FAILURE_LOG.txt\n'
