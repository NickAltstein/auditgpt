# RESULTS — sealed measurements for the Agent Reliability Lab

Every number below is a measured (number, conditions) pair recorded at a
named head: `measuredAt.headCommit = 3a3afe21e1004a301295fc23f5ce069c429b3ac8`
(the engineering-discipline commit; quoted from the `measuredAt` field of
`lab-results/negative-directions.json`, `lab-results/seal/suite-manifest.json`
and `lab-results/seal/flake-sweep.json` — not merely asserted in prose).
Figures from prior sandbox instances whose heads do not resolve in this
history are **superseded**, not merged — see
[RECONCILIATION.md](RECONCILIATION.md).

## CI shape — measured vs inferred

| shape | status | details |
| --- | --- | --- |
| local (this sandbox) | **measured** | PostgreSQL 16.2 (pgserver embedded), user `postgres`, db `auditgpt_lab`, port 5432, Node v24.23.0, receiptd **absent** |
| GitHub Actions (`postgres:16` service container) | **unmeasured / inferred** | the workflow asserts the shape (`AUDITGPT_LAB_PGUSER: postgres`, `POSTGRES_DB: auditgpt_lab`, receiptd absent) and rehearses the fail-fast paths, but no CI run has been observed from this sandbox — push/PR are owner actions |

## Strict suite (receiptd-absent, PG-present — the measured local/CI shape)

| metric | number | conditions |
| --- | --- | --- |
| tests | 50 (49 pass, 0 fail, 1 deliberately-skipped) | strict entry `npm run test:lab`; the 1 skip is the receiptd CLI interop cross-check (optional resource, ADR-013: non-critical) |
| strict refusals | exit 8 (dev escape set), exit 9 (`AUDITGPT_LAB_PGUSER` unset) | both measured: the runner refuses **before any test runs** |
| fail-not-skip | PG-dependent tests FAIL with `FAIL-NOT-SKIP: …` when the declared server is unreachable | `requirePg` (test/lab/pg-helper.mjs); visible skip only under the dev path `test:lab:dev` |

## Negative directions — four quadrants (primary measurement: exit code + fail count)

| quadrant | exit | fail | status |
| --- | --- | --- | --- |
| receiptd-absent + pg-present | 0 | 0 | **measured**, matches recorded expectations |
| receiptd-absent + pg-absent | 1 | **2** | **measured**, matches recorded expectations |
| receiptd-present + pg-present | — | — | unmeasured (receiptd not installed here; a simulated receiptd would be a false provenance claim) |
| receiptd-present + pg-absent | — | — | unmeasured (same) |

- The both-absent fail count is the **measured 2**, not the inferred
  2+7=9: exactly the two top-level PG-dependent tests flip (asserted by the
  transition check — `database invariants`; `end-to-end evaluation, gate,
  evidence verification, replay`); their subtests never register when the
  precondition fails.
- Error strings (supporting evidence, at the named head):
  `FAIL-NOT-SKIP: PostgreSQL was declared (AUDITGPT_LAB_PGUSER pinned by
  test/lab/critical.mjs) but is not reachable. …` (recorded in
  `lab-results/negative-directions.json`).

## Sealed-suite manifest — count equality

| check | result |
| --- | --- |
| `entries.length == suite.total` | **50 == 50** (pass 49, fail 0, skipped 1) |
| equality re-asserted fresh | `--check` mode recomputes a full enumeration + integrated count and compares entry-for-entry against the committed manifest; exercised by REPRODUCE.sh step 6 |
| what the rule caught before sealing | the per-file TAP parser enumerated only top-level tests (33) while the integrated run counts subtests (50) — **the count-equality rule refused to write the manifest** until the parser was fixed. A wrong count caught by a check, not a right count never checked |

Test counts from Node's test runner are conditional on parent test setup success. When `database invariants` threw at `ensureLabSchema` on CI, its 9 nested subtests never registered, producing `# tests 41` instead of `50`. This is why the same command produced different counts on CI vs. local, and why the manifest assertion (`entries.length == suite.total`) held after the fix (`e20326c`) but would have failed had the race been intermittent rather than deterministic. Verifiers should expect the count to reflect parent-test completion, not declared test inventory.

## Flake sweep — claim scoped to the sealed head

| metric | number | conditions |
| --- | --- | --- |
| flakes | **0 in N=5** strict-suite runs | same head `3a3afe2…`, same pinned PG shape, identical outcome counts every run (50/49/0/1, exit 0) — recorded in `lab-results/seal/flake-sweep.json` with `measuredAt.headCommit`; a claim about THIS sealed head, not inherited from any prior instance |

## Chain of trust

| link | value |
| --- | --- |
| artifactHash | `c2194a75bb7c277c23bbe495241bccaec243eaadb53b01622f5479612c7bd383` |
| recordHash (`lab-results/seal/SEAL_RECORD.json`) | `64e4e81ece89452edbf863e0bb7717cd7470c99763d3a4e6b446ceda5e7fab2d` |
| verification | `node scripts/seal.mjs --verify` → 9 files match |
| attestation | `RESULTS_ATTESTATION.md` — **agent-authored**; human attestation is an owner action; no human signature is synthesized |

## Reproduction

`./REPRODUCE.sh` — **10/10 steps passed, exit 0** in this sandbox. The run
itself caught a defect: its step 5 originally regenerated the sealed
measurement JSON mid-reproduction, breaking the seal at step 7; the
measurement scripts are now assert-only by default (writes require
`--record`), and the fix is part of this record.

## Transport (attempted, captured — not claimed)

| item | result |
| --- | --- |
| `git push origin feat/agent-reliability-lab` | **attempted this round before any other work**; failed with the exact, captured reason: `fatal: could not read Username for 'https://github.com': No such device or address` (exit 128) — `lab-results/seal/PUSH_FAILURE_LOG.txt` |
| owner actions | push; open the PR; let CI run; **publish the attestation from an account the agent does not control** |

Everything above is verifiable from the repository alone:
`./REPRODUCE.sh`.
