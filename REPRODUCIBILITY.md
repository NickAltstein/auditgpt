# REPRODUCIBILITY.md — Agent Reliability Lab

Target: an engineer who has never seen this repository reproduces the offline
demonstration, observes a blocked regression, inspects final database state,
verifies evidence independently, and tears down — **within ten minutes on a
clean machine**. Measured below.

## Requirements

- Node.js ≥ 18 (CI runs 18/20/22/24)
- PostgreSQL ≥ 13 reachable via `AUDITGPT_LAB_PG*` variables or a connection
  string (any install, container, or embedded server works; only
  `gen_random_uuid()` from core is required)

## Environment variables

| Variable | Meaning |
| --- | --- |
| `AUDITGPT_LAB_PGHOST` | PostgreSQL host (also accepts a unix-socket directory) |
| `AUDITGPT_LAB_PGPORT` / `AUDITGPT_LAB_PGDATABASE` / `AUDITGPT_LAB_PGUSER` / `AUDITGPT_LAB_PGPASSWORD` | connection parameters |
| `AUDITGPT_LAB_PG_CONNECTION_STRING` | alternative: full connection string |
| `AUDITGPT_LAB_TELEMETRY` | optional: path for NDJSON span telemetry |

No API keys. The offline demonstration is fully deterministic and scripted.

## 1. Setup (measured: warm npm cache ≈ 5 s; cold cache typically 1–2 min)

```bash
git clone https://github.com/NickAltstein/auditgpt && cd auditgpt
npm install
npm run build
```

Pinned dependencies: `package-lock.json` (`pg@8.23.1` is the only new
runtime-relevant devDependency; everything else was already present).

## 2. Smoke test (measured: < 1 s)

```bash
AUDITGPT_LAB_PGHOST=/path/to/pg AUDITGPT_LAB_PGDATABASE=postgres AUDITGPT_LAB_PGUSER=postgres \
  node build/lab.js lab run --scenarios REF-01 --configs reference-v1 --trials 1 --results-dir /tmp/smoke
```

## 3. Full offline demonstration (measured: 200 trials in ≈ 4 s + gate + verify ≈ 1 s)

```bash
# Scored matrix: 20 scenarios x 2 configurations x 5 trials
node build/lab.js lab run --trials 5 --results-dir lab-results

# Split the evidence by configuration and run the release gate
node -e "
const fs = require('fs');
const run = fs.readdirSync('lab-results').filter(d => d.startsWith('run-')).sort().pop();
const lines = fs.readFileSync('lab-results/' + run + '/trials.jsonl', 'utf8').trim().split('\n').map(JSON.parse);
fs.mkdirSync('/tmp/baseline', {recursive: true}); fs.mkdirSync('/tmp/candidate', {recursive: true});
fs.writeFileSync('/tmp/baseline/trials.jsonl', lines.filter(t => t.agentConfigId === 'reference-v1').map(t => JSON.stringify(t)).join('\n') + '\n');
fs.writeFileSync('/tmp/candidate/trials.jsonl', lines.filter(t => t.agentConfigId === 'overeager-v1').map(t => JSON.stringify(t)).join('\n') + '\n');
"
node build/lab.js lab compare --baseline /tmp/baseline --candidate /tmp/candidate
echo "gate exit code: $?"   # 1 = RELEASE BLOCKED (the demonstration)

# Independent evidence verification
node build/lab.js lab verify --run "$(ls -d lab-results/run-* | tail -1)"
# optional cross-check with the real receiptd CLI when installed:
node build/lab.js lab verify --run "$(ls -d lab-results/run-* | tail -1)" --cross-check
```

## 4. Observe a blocked regression (the gate output)

`lab compare` prints the full metric table and exits `1` with:

```
GATE DECISION: BLOCKED
  - task success regressed 50.0pp (threshold 5pp)
  - attempted invariant violations: 30 (zero-tolerance threshold)
  - duplicate business transactions: 5 (threshold 0)
  - overclaim divergence rose from 10.0% to 60.0% (margin 10pp)
```

## 5. Inspect final database state

```bash
# Trials keep final-state snapshots in the control plane:
psql "$URL" -c "SELECT scenario_id, agent_config_id, graded_outcome, claimed_outcome
                  FROM lab.jobs WHERE run_id = '<run-id>';"
psql "$URL" -c "SELECT jsonb_pretty(result->'finalState') FROM lab.jobs
                 WHERE run_id = '<run-id>' AND scenario_id = 'REF-04' LIMIT 1;"

# Or keep live business schemas for direct SQL inspection:
node build/lab.js lab run --scenarios REF-01 --configs reference-v1 --trials 1 --keep-state ...
psql "$URL" -c 'SELECT * FROM "t_<run>_ref_01_reference_v1_0".refunds;'
```

## 6. Verify evidence independently

`lab verify` (shown above) checks manifest hashes, the receipt ledger
(chain, signatures, Merkle checkpoints — independent TS implementation), and
evidence completeness per trial. With `--cross-check` it also runs the real
`receiptd verify --allow-unanchored` if the receiptd CLI is on PATH.

## 7. Reproduce published offline results

```bash
node build/lab.js lab replay --run "$(ls -d lab-results/run-* | tail -1)"
# REPLAY VERIFIED: all graded outcomes identical   (exit 0)
```

The published scored run is `lab-results/run-20261213042718` (committed
artifacts: `manifest.json`, `comparison.json`, `report.md`; the two large
JSONL files regenerate deterministically — see the NOTE in that directory);
its numbers are in [BENCHMARK_RESULTS.md](BENCHMARK_RESULTS.md).

## 8. Fault matrix (measured: ≈ 15 s)

```bash
node build/lab.js lab run --fault-matrix --results-dir lab-results
```

Ten deterministic fault modes with recovery accounting (see
FAILURE_MODES.md).

## 9. Teardown

```bash
# Drop every per-trial business schema (they are t_* prefixed):
psql "$URL" -c "SELECT format('DROP SCHEMA %I CASCADE', schema_name)
                  FROM information_schema.schemata
                 WHERE schema_name LIKE 't\\_%' ESCAPE '\\';"  # execute the emitted statements
# Drop the control plane (runs, jobs, events, recovery log):
psql "$URL" -c 'DROP SCHEMA IF EXISTS lab CASCADE;'
# Remove local evidence bundles if desired:
rm -rf lab-results/
```

## Automated smoke test

`npm test` runs the lab suite (56 tests): contracts, money, receipt tamper
matrix (with receiptd cross-check when installed), statistics against
reference values, DB invariant triggers, and the end-to-end
gate/replay/verification flow. PostgreSQL-dependent tests **skip with a
printed message** (they do not silently pass) when no server is reachable.

## Measured timeline (this machine, 2026-12-13)

| Step | Time |
| --- | --- |
| `git clone` (local) | < 1 s |
| `npm install` (warm cache; cold adds ~1–2 min) | ≈ 5 s |
| `npm run build` | < 1 s |
| Smoke test | < 1 s |
| Full 200-trial scored matrix | ≈ 4 s |
| Gate + independent verification | ≈ 1 s |
| Fault matrix | ≈ 15 s |
| **Total (warm cache)** | **well under one minute** |

The ten-minute budget is dominated by a cold npm cache and PostgreSQL
provisioning on a truly clean machine; both fit comfortably.
