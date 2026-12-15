# RESULTS — sealed measurements for the Agent Reliability Lab

Every number below is a measured `(number, conditions)` pair recorded at a
named head: `measuredAt.headCommit = a1a446b4b94c6ab659dc513263cc2884ba39224c`
(quoted from the `measuredAt` field of `lab-results/negative-directions.json`,
`lab-results/seal/suite-manifest.json`, `lab-results/seal/flake-sweep.json`,
and `lab-results/seal/SEAL_RECORD.json`). The seal commit sits immediately
above `a1a446b` and modifies only these seal records and documentation.
Figures from prior sandbox instances whose heads do not resolve in this
history are **superseded**, not merged — see
[RECONCILIATION.md](RECONCILIATION.md).

## CI shape — measured locally and on GitHub Actions

| shape | status | details |
| --- | --- | --- |
| local (macOS arm64, `receiptd`-absent) | **measured** | PostgreSQL `17.11` (Homebrew), user `postgres`, db `auditgpt_lab`, port `5432`, Node `v26.8.1`, `receiptd` **absent** from `PATH` |
| local (macOS arm64, `receiptd`-present) | **measured** | Same PostgreSQL + Node, with real `receiptd 1.3.1` on `PATH` |
| GitHub Actions `lab` (`postgres:16`, `receiptd`-absent) | **measured green** | Run [`49234324352`](https://github.com/NickAltstein/auditgpt/actions/runs/49234324352) (job `151465442790`, Node 22): `npm test` `56` tests (`55 pass, 0 fail, 1 skip`), manifest check, negative-directions, seal verify, gate block, replay, fault matrix |
| GitHub Actions `cross-verify` (`postgres:16`, `receiptd==1.3.1`) | **measured green** | Run [`49234324352`](https://github.com/NickAltstein/auditgpt/actions/runs/49234324352) (job `151465442397`, Node 22, Python 3.12): `npm run test:lab` `50/50` passed, `0` failed, `0` skipped |

## Test suite counts (exact, measured at `a1a446b`)

| command | total | pass | fail | skipped | conditions |
| --- | ---: | ---: | ---: | ---: | --- |
| `npm run test:lab` | 50 | 49 | 0 | 1 | `receiptd`-absent, PG-present (the 1 skip is the optional `receiptd` CLI interop cross-check, ADR-013) |
| `npm run test:lab` | 50 | 50 | 0 | 0 | `receiptd`-present (`1.3.1`), PG-present (measured locally and in CI `cross-verify`) |
| `npm test` | 56 + 5 | 55 + 5 | 0 | 1 | `receiptd`-absent: `6` tests in `test/assertions.test.mjs` + `50` in `test/lab/*.test.mjs` (`node --test`) + `5` checks in `examples/test-runner.mjs` |
| strict refusals | — | — | — | — | exit `8` (`AUDITGPT_LAB_DEV_SKIP_CRITICAL=1` set), exit `9` (`AUDITGPT_LAB_PGUSER` unset) — both refuse **before any test runs** |
| fail-not-skip | — | — | — | — | PG-dependent tests FAIL with `FAIL-NOT-SKIP: …` when the declared server is unreachable (`requirePg`, `test/lab/pg-helper.mjs`); visible skip only under `npm run test:lab:dev` |

## Negative directions — all four quadrants (measured at `a1a446b`)

| quadrant | tests | pass | fail | skipped | exit | status |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| `receiptd`-absent + `pg`-present | 50 | 49 | 0 | 1 | 0 | **measured** (sealed in `lab-results/negative-directions.json`) |
| `receiptd`-absent + `pg`-absent | 33 | 30 | **2** | 1 | 1 | **measured** (sealed in `lab-results/negative-directions.json`) |
| `receiptd`-present + `pg`-present | 50 | 50 | 0 | 0 | 0 | **measured** (local `receiptd 1.3.1` and CI `cross-verify` `49234324352`) |
| `receiptd`-present + `pg`-absent | 33 | 31 | **2** | 0 | 1 | **measured** (local `receiptd 1.3.1`, unreachable PG socket `/tmp/pg-absent-socket`) |

- The `pg`-absent fail count is the **measured 2** in both `receiptd` shapes:
  exactly the two top-level PG-dependent tests flip (`database invariants`;
  `end-to-end evaluation, gate, evidence verification, replay`); their nested
  subtests never register when the precondition fails.
- Error string recorded in `lab-results/negative-directions.json`:
  `FAIL-NOT-SKIP: PostgreSQL was declared (AUDITGPT_LAB_PGUSER pinned by test/lab/critical.mjs) but is not reachable. …`

## Sealed-suite manifest — count equality

| check | result |
| --- | --- |
| `entries.length == suite.total` | **50 == 50** (pass 49, fail 0, skipped 1; `receiptd`-absent shape) |
| equality re-asserted fresh | `--check` mode recomputes per-file enumeration + integrated count and compares entry-for-entry against the committed manifest (`REPRODUCE.sh` step 6) |
| what the rule caught before sealing | per-file TAP parser originally enumerated only top-level tests (33) while integrated run counts subtests (50) — the count-equality rule refused to write the manifest until the parser was fixed |

**Conditional test-count note (historical pre-`e20326c` `41`-count race):** Test counts from Node's test runner depend on parent-test setup completion. Before commit `e20326c` serialized `ensureLabSchema` with a session-scoped PostgreSQL advisory lock, `database invariants` threw on parallel CI setup and its 9 nested subtests never registered, producing `# tests 41` instead of `50`. After `e20326c`, `test:lab` reliably registers all `50` tests and `npm test` registers `56` Node tests (`6` assertion + `50` lab) plus `5` example checks.

## Flake sweep — scoped to the sealed head

| metric | number | conditions |
| --- | --- | --- |
| flakes | **0 in N=5** strict-suite runs | head `a1a446b4b94c6ab659dc513263cc2884ba39224c`, pinned PG shape, `receiptd`-absent, identical outcome counts every run (`50/49/0/1`, exit `0`) — recorded in `lab-results/seal/flake-sweep.json` |

## Chain of trust

| link | value |
| --- | --- |
| `measuredAt.headCommit` | `a1a446b4b94c6ab659dc513263cc2884ba39224c` |
| `artifactHash` | `b8fa3ec38021eeea82b6769dc821414909f3a102012a80a35941ab29ae54ab5d` |
| `recordHash` (`lab-results/seal/SEAL_RECORD.json`) | `a64e6bbfa4fc149c2b57dda354ad78314be1ad5c9e6b673891985169b7c6c3a3` |
| verification | `node scripts/seal.mjs --verify` → `9 files match` |
| attestation | `RESULTS_ATTESTATION.md` — **agent-authored**; human attestation remains an owner action |

## Live model-backed run (separate from scripted seal)

In addition to the sealed deterministic scripted matrix above, a live local LLM run was executed on 2026-12-15 (`15c276d`, bundle `lab-results/model-qwen25-3b-v1/`, full table in [MODEL_BENCHMARK_RESULTS.md](MODEL_BENCHMARK_RESULTS.md)):

| model / provider | trials | cost | graded success | claimed | divergence | censored (KM) | violations / dupes | gate (`lab compare`) | `receiptd` cross-check |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- | --- |
| `ollama/qwen2.5:3b` (`temp=0`) | 20 | `$0` (local) | `40.0%` (`8/20`) | `45.0%` | `5.0%` (`PROC-04`) | `45.0%` (`24.4%`) | `0` / `0` | **BLOCKED (exit 1)** (`McNemar p=0.0020`) | `56` receipts, **exit 0** (`AUTHENTIC`) |

## Reproduction

Run `./REPRODUCE.sh` (with `AUDITGPT_LAB_PGUSER=postgres`, `AUDITGPT_LAB_PGDATABASE=auditgpt_lab`, `AUDITGPT_LAB_PGHOST=127.0.0.1`, `AUDITGPT_LAB_PGPORT=5432`, and `receiptd` absent from `PATH`): **10/10 steps pass, exit 0**. Measurement scripts are assert-only by default (writes require `--record`).
