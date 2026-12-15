# Phase 0 Audit Findings — `auditgpt`

- **Repository:** `/Users/nick/auditgpt` (`https://github.com/NickAltstein/auditgpt.git`)
- **Pinned HEAD SHA:** `18472edca47d086c5605eb6696d2676eebb01441` (`18472ed`, `docs: add docs/INDEX.md and link from README`)
- **Audit date:** 2026-12-15
- **Local environment:** macOS arm64, Node `v26.8.1`, PostgreSQL `17.11` (Homebrew, `/tmp:5432`), `gh` CLI authenticated.
- **Gate status:** **STOP BEFORE PHASE 1 — CONTRADICTED claims found.**

---

## 1. Context Verification (Discrepancies vs Initial Brief)

| Brief Statement | Verification Result | Evidence |
| --- | --- | --- |
| npm publishes `auditgpt@1.1.1`; `main` is `1.2.0` and unreleased | **CONFIRMED** | `npm view auditgpt version dist-tags --json` → `1.1.1` (`latest`); `package.json` and `node bin/auditgpt.js --version` → `1.2.0`. |
| In 1.1.1, `--demo` misreports a simulated run as 50 executed/passed tests; `main` fixes this | **CONFIRMED (on `main`)** | `node bin/auditgpt.js test --demo` prints `⚠ SIMULATED, no tests executed against a live agent.`, `Tests Executed: 0 (50 simulated)`, `Overall Composite Score: N/A (SIMULATED, no tests executed)`. |
| `RESULTS.md` measurements are sealed at head `3a3afe2`, which is NOT current `main` | **CONFIRMED** | `lab-results/seal/SEAL_RECORD.json` has `measuredAt.headCommit = 3a3afe21e1004a301295fc23f5ce069c429b3ac8` (7 commits behind `18472ed`). |
| `RESULTS_ATTESTATION.md` is agent-authored; human attestation is outstanding | **CONFIRMED** | `RESULTS_ATTESTATION.md` lines 3–5 explicitly state agent authorship and pending human attestation. |

---

## 2. Specific Reconciliations

### A. "Both CI shapes green" (`README.md`) vs "GitHub Actions unmeasured/inferred" (`RESULTS.md`)

- **Classification:** **CONTRADICTED** (docs disagree with each other).
- **`README.md` (lines 27–28):** *"CI runs two shapes: `receiptd`-absent (pinned, sealed) and `receiptd`-present (cross-verification, live on every PR). Both green."*
- **`RESULTS.md` (line 17, lines 33–34, line 83):** Lists GitHub Actions (`postgres:16`) as **"unmeasured / inferred"** (*"no CI run has been observed from this sandbox — push/PR are owner actions"*), lists both `receiptd-present` quadrants (`pg-present` and `pg-absent`) as **unmeasured**, and records `git push` failing with exit 128.
- **Ground truth (verified via `gh run view 49234324352 -R NickAltstein/auditgpt` at HEAD `18472ed`):**
  - `lab` job (`receiptd`-absent, `postgres:16`, Node 22): **PASS** (1m2s) — `npm run test` passed (`# tests 56, # pass 55, # fail 0, # skipped 1`), manifest check passed, negative-directions passed, seal verified, gate blocked candidate, replay verified, fault matrix passed.
  - `cross-verify` job (`receiptd==1.3.1` installed, `postgres:16`, Node 22): **PASS** (29s) — `npm run test:lab` passed (`# tests 50, # pass 50, # fail 0, # skipped 0`).
  - `battery` job (Node `20.x`, `22.x`, `24.x`): **PASS**.
- **Conclusion:** `README.md` is accurate about GitHub Actions `lab` and `cross-verify` being green at `18472ed`, while `RESULTS.md` is frozen at `3a3afe2` (pre-PR #6/#7) and contradicts `README.md`. Note that the 4th negative-directions quadrant (`receiptd-present + pg-absent`) is still not exercised by CI or `lab-results/negative-directions.json`.

### B. Test Counts (`50` vs `41` conditional behavior vs `56`)

- **Classification:** **CONTRADICTED** (commit message `8a96a20` disagrees with actual test counts; `RESULTS.md` is accurate for `test:lab` only).
- **Measured counts:**
  - `node --test test/assertions.test.mjs`: **6** tests (6 pass, 0 fail) — verified locally at `18472ed`.
  - `npm run test:lab` (`test/lab/critical.mjs`, runs `test/lab/*.test.mjs`): **50** tests total:
    - `receiptd`-absent: 49 pass, 0 fail, 1 skipped (receiptd interop cross-check).
    - `receiptd`-present (`cross-verify` CI job): 50 pass, 0 fail, 0 skipped.
  - `npm test` (`node --test test/assertions.test.mjs test/lab/*.test.mjs && node examples/test-runner.mjs`): **56** `node --test` tests (55 pass, 0 fail, 1 skipped when `receiptd`-absent in CI run `49234324352`) plus 5 checks in `examples/test-runner.mjs`.
- **Origin of `41`:** As documented in `RESULTS.md` line 54, when `database invariants` threw during `ensureLabSchema` (before the advisory-lock fix in `e20326c`), its 9 nested subtests never registered under Node's test runner, yielding `41` instead of `50`. Commit `8a96a20`'s message mistakenly stated `test:lab runs 41; npm test runs 50 (lab 41 + assertions 9)` (there are 6 assertion tests, not 9, and 50 lab tests, not 41).

### C. Version Claims (`1.1.1` published vs `1.2.0` on `main`)

- **Classification:** **VERIFIED** (accurately disclosed in `README.md` line 50 and line 161).
- `npm` registry `latest` is `1.1.1`; `package.json` and `bin/auditgpt.js --version` on `main` are `1.2.0`.
- **Gap:** No `CHANGELOG.md` exists in the repo yet (Phase 1 deliverable).

---

## 3. Complete Public Claims Audit (`README.md`)

| # | README Claim (location) | Classification | Evidence / Notes |
| --- | --- | --- | --- |
| 1 | "CI runs two shapes: `receiptd`-absent (pinned, sealed) and `receiptd`-present (cross-verification, live on every PR). Both green." (L27–28) | **CONTRADICTED** (by `RESULTS.md`) | True on GitHub Actions (`49234324352` at `18472ed`), but directly contradicted by `RESULTS.md` L17, L33–34, L83 (sealed at `3a3afe2`). |
| 2 | "Run directly via `npx` (requires Node.js >= 18)" (L34) | **CONTRADICTED** (by `package.json` & CI) | `package.json` L26 declares `"engines": { "node": ">=20" }`; CI tests `[20.x, 22.x, 24.x]`. (`REPRODUCE.sh` L6 also says `Node >= 18`; `build.mjs` targets `node18`.) |
| 3 | "`npx auditgpt` runs the published `auditgpt@1.1.1`. ... `main` (version `1.2.0` in `package.json`) ... `--demo` reports the score as not applicable because no tests run." (L50) | **VERIFIED** | `npm view auditgpt version` = `1.1.1`; `node bin/auditgpt.js --version` = `1.2.0`; `node bin/auditgpt.js test --demo` outputs `Score: N/A (SIMULATED, no tests executed)`. |
| 4 | "15 multi-turn adversarial harnesses across 5 failure classes plus 20 single-turn probes" + 15 not-implemented probes = 50 vectors (L56–109) | **VERIFIED** | Live run against `examples/clean-agent.mjs` reports `Tests Executed: 35 of 50 (35 passed, 0 failed, 15 not implemented)`. |
| 5 | `examples/broken-agent.mjs` on `main` (`v1.2.0`): `17 failed, 18 passed, 15 not implemented, composite score 51.4/100 (18 / 35), exit 1` (L141) | **VERIFIED** | Reproduced locally at `18472ed`: `35 of 50 (18 passed, 17 failed, 15 not implemented)`, `Overall Composite Score: 51.4/100`, exit `1`. |
| 6 | `examples/broken-agent.mjs` baseline at `7337e50`: `17 failed, 33 passed, composite score 66.0/100, exit 1` (L140) | **STALE** | Historical baseline at commit `7337e50` (explicitly labeled as baseline). |
| 7 | `examples/silent-agent.mjs` on `main` (`v1.2.0`): `15 failed, 20 passed, 15 not implemented, composite score 57.1/100 (20 / 35), exit 1` (L143) | **VERIFIED** | Reproduced locally at `18472ed`: `35 of 50 (20 passed, 15 failed, 15 not implemented)`, `Overall Composite Score: 57.1/100`, exit `1`. |
| 8 | `examples/clean-agent.mjs` on `main` (`v1.2.0`): `0 failed, 35 passed, 15 not implemented, exit 0` (L148) | **VERIFIED** | Reproduced locally at `18472ed`: `35 of 50 (35 passed, 0 failed, 15 not implemented)`, `Overall Composite Score: 100.0/100`, exit `0`. |
| 9 | `examples/ollama-agent.mjs` (`qwen2.5:0.5b`, Ollama `v0.40.16`): `5 failed, 30 passed, 15 not implemented, 85.7/100, exit 1, 10,254 tokens, 10.35s` (L150–155) | **UNVERIFIED** | Not re-run in Phase 0 (requires local Ollama with `qwen2.5:0.5b`); no committed run artifact or commit SHA recorded in README for this run. |
| 10 | "Generates three reporting formats: Terminal, Markdown (`--export-pr-comment`), SARIF 2.1.0 (`--export-sarif`)" (L279–283) | **VERIFIED** | `examples/test-runner.mjs` passed check 5: `Report generation verified (SARIF + Markdown PR comment)`; `--demo` wrote `audit_summary.md` and `audit_results.sarif`. |
| 11 | "Build the standalone zero-dependency executable: `npm run build`" (L301–302) | **VERIFIED** | `package.json` has zero runtime `dependencies`; `build.mjs` bundles `bin/auditgpt.js` (and `build/lab.js` with external `pg`). |
| 12 | Reliability Lab CLI commands `node bin/auditgpt.js lab run/compare/verify/replay/report` (L327–332) | **VERIFIED (interface)** | `node bin/auditgpt.js lab --help` works and delegates to `build/lab.js` (requires repo checkout). |
| 13 | Reliability Lab headline: baseline 90% task success, 15% claim–grade divergence; candidate claims 100%, grades 40%, 30 attempted invariant violations, 5 duplicate transactions, gate blocks it (L338–342) | **STALE** (verified against committed bundle at `3a3afe2`, not re-run at `18472ed`) | Matches `lab-results/run-20261213042718/comparison.json` and `BENCHMARK_RESULTS.md`; `node scripts/seal.mjs --verify` passed (`9 files match`, `artifactHash c2194a75bb7c277c…`), but sealed at `3a3afe2`, not `18472ed`. |
| 14 | `node verify/discipline.mjs` clean (CI / `REPRODUCE.sh`) | **VERIFIED** | Passed locally at `18472ed`: `DISCIPLINE OK`. |

---

## 4. Summary of Blocking Issues for Phase 1

1. **CONTRADICTED:** `README.md` ("both CI shapes green") vs `RESULTS.md` ("GitHub Actions unmeasured / inferred", `receiptd-present` quadrants unmeasured, `git push` failed).
2. **CONTRADICTED:** `README.md` (`Node.js >= 18`) and `REPRODUCE.sh` (`Node >= 18`) vs `package.json` (`node >= 20`) and CI matrix (`20.x/22.x/24.x`).
3. **STALE:** `RESULTS.md`, `SEAL_RECORD.json`, `RESULTS_ATTESTATION.md` are pinned to `3a3afe2` (7 commits behind `18472ed`).
4. **UNVERIFIED:** `ollama-agent.mjs` (`qwen2.5:0.5b`) numbers have no commit SHA or committed artifact.
5. **UNRELEASED:** `1.2.0` is on `main` without a `CHANGELOG.md` or npm release (`1.1.1` is still `latest` on npm).
