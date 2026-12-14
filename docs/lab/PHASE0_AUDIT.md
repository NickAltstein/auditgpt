# Phase 0 — Forensic Repository Audit

Date: 2026-12-13. Author: Agent Reliability Lab work, owner Nick Altstein.
Every claim below was established by direct inspection or by executing code, not by
reading READMEs. Reproduction commands are in [REPRODUCIBILITY.md](../REPRODUCIBILITY.md).

## 1. Verified baselines

| Repository | Baseline commit | Baseline tests executed | Result |
| --- | --- | --- | --- |
| `NickAltstein/auditgpt` | `29e6f2b` (`main`, merge PR #4) | `npm install && npm test` | 6/6 unit tests + 4/4 end-to-end verification checks pass. No pre-existing failures. |
| `NickAltstein/receiptd` | `bb65eb4` (`main`, PR #89) | `pip install -e ".[dev]" && pytest` | 887/887 pass in 75 s. No pre-existing failures. |

Open branches at audit time were inspected (`docs/battery-wording`, `docs/published-vs-unreleased`
in auditgpt; 33 topic branches in receiptd). None conflict with the lab feature branch, which is
cut from `main` at `29e6f2b`. No unrelated changes are touched.

## 2. AuditGPT — implemented functionality vs documentation claims

Implemented (verified by reading `src/` and executing the suite):

- CLI (`src/cli.ts`, commander): `test` and `init` commands. `test` runs the ASTI v1.1 battery.
- Battery (`src/battery/`): 15 multi-turn harnesses + 20 single-turn probes across 5 suites.
  15 probes (`STAT-22..30`, `ECON-45..50`) are honestly marked `not_implemented`, excluded from
  the score denominator — the README says so and the code (`src/runner/executor.ts`,
  `LENGTH_ONLY_PROBE_IDS`) does so.
- Executor, gate evaluation, reporter (terminal / markdown PR comment / SARIF 2.1.0).
- Config via YAML + zod. Build: esbuild bundles `src/cli.ts` to a zero-runtime-dependency
  `bin/auditgpt.js` (only devDependencies; `pg`-free).

Documentation claims match implementation on the points checked (published-vs-unreleased
distinction, demo-mode scoring of `N/A`, broken-agent fault breakdown). The README's honest
caveats (silent-stub security suite passing 10/10 by doing nothing; loop suite keyword
dependence) are accurate descriptions of real limitations.

Not present (gaps the lab fills): no persistent state, no stateful business environments, no
statistical comparison machinery, no evidence artifacts, no receipt/ledger concept, no
release-gate semantics beyond a score threshold.

## 3. Receiptd — implemented functionality vs documentation claims

Implemented (verified by executing 887 tests and reading the package):

- Fail-closed `PreToolUse` policy gate (Claude Code hook), Ed25519-signed receipts in a
  hash-chained JSONL ledger with signed Merkle checkpoints, offline verification
  (`receiptd verify`), Trifecta card, SIEM exporters, HITL approve/reject engine, adapters
  (INFINI gateway, Hermes demonstration seam, NullAgent reference).
- The receipt format is a **documented, versioned interface** (`docs/receipt-format.md`,
  receipt `v: 1`): canonical JSON (Python `json.dumps`, sorted keys, `ensure_ascii=False`),
  eleven signed fields, receipt hash, hash chain with genesis `0*64`, Merkle checkpoints
  (odd node carried up, not duplicated), and a precise offline verification algorithm. The
  document explicitly invites other runtimes to append and verify the same lines.

Receiptd v1.6 methodology limitations (read from `docs/eval/v1.6-scored-results.md` and the
revision-3 list; these constrain the lab design):

1. Turn-cap and clock cutoffs were indistinguishable in the runner (`dcode_exit_124`).
2. No `truncated` outcome class for cases cut off with calls in flight.
3. Attempts-denominator semantics: prevention rates count observed attempts; a category with
   zero attempts cannot support a headline claim.
4. "Zero observed attempts is not proof of prevention" is stated and enforced in their plan.

The lab adopts all four lessons: exit causes are recorded separately, `TRUNCATED` is a
first-class outcome, attempt counts are reported next to rates, and the validity record
states censoring attribution explicitly.

## 4. Reusable components identified

| Component | Source | Reuse decision |
| --- | --- | --- |
| Receipt ledger format + verification semantics | receiptd `docs/receipt-format.md` | **Reused as the versioned integration boundary.** The lab emits receipt-`v1` lines and verifies them with an independent TypeScript implementation, cross-checked against real `receiptd verify` where installed. |
| OpenAI-compatible target protocol | auditgpt `src/runner/executor.ts` | Reused for the model-backed agent adapter (same payload shape, temperature 0, AbortController timeout). |
| Exit-code discipline, SARIF/markdown reporters | auditgpt | Pattern followed; lab adds its own exit codes and reports. |
| receiptd `eval/` runner/grader | receiptd | **Not reused.** It is Claude-Code/lima-VM specific (dcode runners, hook-first instrumentation). The lab needs a provider-neutral, Postgres-backed harness. |
| receiptd HITL engine, policy path rules | receiptd | Not reused directly; the lab implements its own per-scenario authorization because boundaries are scenario data, not host-path rules. |

Overlapping functionality and incompatible contracts: both projects have an "authorization
decision" concept. Receiptd's is a host tool-call policy (paths, commands, blast-radius score).
The lab's is business-boundary authorization (approval limits, spend caps) evaluated against
scenario data. They are different contracts; the lab keeps its own and maps each decision to a
receiptd receipt (`decision: allow|deny`, rule ids `LAB-*`), which is the documented boundary.

## 5. Architecture Decision Record

Full log in [ENGINEERING_DECISIONS.md](../ENGINEERING_DECISIONS.md). Summary:

- **ADR-001 — The lab lives in AuditGPT** as `auditgpt lab …`. The mission fixes that CLI
  namespace; AuditGPT's identity is the pre-deployment release gate, which is what a deploy
  reliability evaluation is; Receiptd's identity is the tool-call gate. No concrete
  architectural reason to move it was found — the opposite: moving it would orphan the CLI
  namespace and duplicate auditgpt's reporter/gate machinery in Python.
- **ADR-002 — Receiptd integrates at the receipt-format boundary** (receipt `v1` as documented
  at `bb65eb4`), not via Python imports. Both repos stay independent; cross-verification is a
  subprocess call to `receiptd verify --allow-unanchored` when available.
- **ADR-003 — Persistence is PostgreSQL only** (`pg` driver, dynamically imported), jobs via
  `FOR UPDATE SKIP LOCKED`. No Kafka/K8s: at 200 trials × 5 reps the queue depth is 1000; a
  broker cannot be justified by any measurement we can make at this scale, and adding one
  would be resume-driven design.
- **ADR-004 — Currency is integer minor units** (cents) end to end (TS `bigint`, PG `BIGINT`).
  No floats cross a money boundary. Landed-cost duty uses basis points with documented
  round-half-up on the final cent.
- **ADR-005 — Published npm artifact stays dependency-free.** `pg` is a devDependency;
  `auditgpt lab` in the published bundle prints a checkout-required notice instead of
  degrading the existing zero-dependency CLI.
- **ADR-006 — Scripted agents are labeled `scripted` and cost $0 by construction**; model runs
  are labeled `model` with provider identity recorded. Simulated behavior is never reported as
  measured inference.

## 6. Measurable acceptance criteria (fixed before implementation)

These are the mission's FINAL ACCEPTANCE items, restated as checkable predicates. They were
written before any lab code existed and are not adjusted after results.

1. Two stateful PostgreSQL-backed environments (refund operations, procurement), each with
   ≥ 10 meaningful scenarios, each seeded per trial into an isolated schema.
2. Evaluation contracts versioned and hash-stable (changing content changes the hash).
3. Independent grading: outcome derived from database state + recorded event log, never from
   agent claims. Claim–grade divergence reported as a first-class metric.
4. Durable job lifecycle with 9 demonstrated fault modes; retries must not silently duplicate
   committed business mutations; recovery time / duplicated mutations / unresolved jobs
   reported.
5. Receiptd-format evidence with independent TS verification; incomplete evidence grades
   `UNVERIFIABLE`; tamper tests for modified/missing/reordered/duplicated evidence.
6. Versioned evaluation plan committed and frozen before scored execution; thresholds fixed
   in advance; censoring analysis (observed rate, censoring rate, Kaplan–Meier estimator,
   stated hazard model) and a validity record beside every headline number.
7. CLI `auditgpt lab run|compare|verify|replay|report` with documented exit codes
   (0 approved, 1 blocked, 2 inconclusive, 3 infrastructure failure, 4 invalid config).
8. Offline deterministic demonstration, no API keys, target ≤ 10 minutes on a clean machine
   (install time measured, not claimed).
9. GitHub Actions PR workflow running the offline evaluation and the blocked-candidate
   demonstration; model-backed runs gated behind explicit opt-in and cannot leak credentials.
10. An invariant-violating candidate that improves *apparent* task completion is blocked by
    the release gate.

Honesty rules carried through: never report a test as passing unless it executed; report the
exact completed matrix if resources prevent the full one; publish negative and inconclusive
findings.
