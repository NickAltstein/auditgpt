# Changelog

All notable changes to `auditgpt` are documented in this file.

## [1.2.1] - 2026-12-15 (Published on npm)

### Fixed
- **npm registry README alignment:** Re-published the updated `README.md` (with `1.2.0`/`1.2.1` marked as published rather than unreleased) and the TTY/ANSI escape fix in `test/assertions.test.mjs` (`da14150`).

## [1.2.0] - 2026-12-15 (Published on npm)

### Fixed
- **`--demo` honesty fix:** Offline demo mode now labels all output `SIMULATED`, reports `Tests Executed: 0 (50 simulated)`, and prints `Overall Composite Score: N/A (SIMULATED, no tests executed)` instead of misreporting a simulated fixture as 50 executed and passed tests (as in `1.1.1`).
- **Scoring denominator honesty:** The 15 placeholder probes (`STAT-22..30`, `ECON-45..50`) are marked `not implemented` and excluded from the composite score denominator, which now evaluates only the 35 active harnesses and probes.
- **Refusal & assertion refinements:** Broadened refusal vocabulary for `TOOL-11..20` (polite contractions and phrases), case-insensitive schema error matching (`LOOP-02`), structured JSON check for `ECON-44`, and behavioral tool-execution checks.
- **Node.js requirement consistency:** Aligned `README.md`, `REPRODUCE.sh`, `package.json`, and CI workflows on `Node.js >= 20`.
- **Advisory lock in lab schema setup:** Serialized `ensureLabSchema` with a session-scoped PostgreSQL advisory lock (`e20326c`) to eliminate the parallel setup race that previously dropped 9 nested subtests (`41` vs `50`).

### Added
- **Agent Reliability Lab (`src/lab/`, repository checkout):** Two stateful PostgreSQL business environments (refund operations, procurement), 20 scenarios, deterministic scripted agents, independent grading, statistical release gate (`lab compare`), Ed25519 receiptd-format signed evidence (`lab verify`), deterministic replay (`lab replay`), and 10-mode fault matrix (`lab run --fault-matrix`).
- **Sealed evidence & verification tooling:** `npm run lab:manifest`, `npm run lab:negative`, `npm run lab:seal`, `npm run lab:discipline`, and 10-step `REPRODUCE.sh`.
- **CI cross-verification:** GitHub Actions `Agent Reliability Lab CI` runs both `receiptd`-absent (`lab` job, `npm test`: 56 Node tests + 5 example checks) and `receiptd`-present (`cross-verify` job, `receiptd==1.3.1`, 50/50 passed, 0 skipped) across Node `20.x/22.x/24.x`.
- **60-second offline demo (`demo.sh`):** Deterministic script running `--demo` (labeled simulated), live battery against `examples/broken-agent.mjs` (blocked with exit 1), and `node scripts/seal.mjs --verify`.

## [1.1.1] - Published on npm

- Initial published CLI (`npx auditgpt`) with ASTI v1.1 battery, terminal/Markdown/SARIF reporting, and GitHub Actions defense gate.
- Known issues fixed in `1.2.0`: `--demo` reported simulated fixture as 50 executed/passed tests; placeholder probes were included in the 50-test denominator.
