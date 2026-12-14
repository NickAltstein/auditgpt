# ARCHITECTURE.md — Agent Reliability Lab

The lab answers one question with executable evidence: **is an agent
configuration change reliable enough to deploy?** Everything below exists to
make that answer honest.

```
┌─────────────────────────────  auditgpt lab  ─────────────────────────────┐
│                                                                          │
│  run ──► plan (frozen) ──► job matrix ──► workers ──► trial records      │
│                                        │            │                     │
│                              lab.jobs (SKIP LOCKED) │                     │
│                                        │            ▼                     │
│                                        │      ┌─ harness ─────────────┐   │
│                                        │      │ tool boundary         │   │
│                                        │      │  ├ authorization ─────┼──► receipts (receiptd v1)
│                                        │      │  ├ budget/timeout    │   │   Ed25519 + hash chain
│                                        │      │  └ fault hooks       │   │   + Merkle checkpoint
│                                        │      │       │              │   │
│                                        │      │       ▼              │   │
│                                        │      │  environment A/B     │   │
│                                        │      │  (per-trial schema)  │   │
│                                        │      └──────┬───────────────┘   │
│                                        │             ▼                   │
│                                        │      lab.events (append-only)   │
│                                        ▼                                   │
│                              grader (independent)                         │
│                                DB state + events ── never claims          │
│                                        ▼                                   │
│  compare ──► statistics (Wilson/McNemar/KM/validity) ──► GATE (0/1/2)     │
│  verify ───► manifest + ledger (TS verifier [+ receiptd cross-check])     │
│  replay ───► re-execute and diff graded outcomes                          │
│  report ───► terminal + report.md                                        │
└──────────────────────────────────────────────────────────────────────────┘
```

## Module map

| Module | Responsibility |
| --- | --- |
| `src/lab/contracts.ts` | Versioned contracts (`lab/*@1`), canonical JSON, content hashing, the closed 8-way outcome classification and its precedence |
| `src/lab/money.ts` | Integer minor units; basis-point duty with documented half-up rounding |
| `src/lab/db.ts` | `pg` access (dynamic import, devDependency), `lab` control-plane schema, per-trial schema naming |
| `src/lab/authorization.ts` | Fail-closed tool boundary: allowlist, JSON-Schema argument validation, approval limits; every decision is receipted |
| `src/lab/environments/` | Refund ops and procurement simulators: DDL with trigger-enforced invariants, deterministic seeding, tool execution, predicate registries |
| `src/lab/scenarios/` | The 20 frozen scenario contracts with obligation records and the dev/held-out split |
| `src/lab/agents/` | Provider-neutral agent interface; scripted reference/candidate; OpenAI-compatible model adapter (explicit opt-in) |
| `src/lab/evaluator/grader.ts` | Independent grading from DB state + recorded events; policy vs correctness severity; INCORRECT_REFUSAL detection |
| `src/lab/runtime/` | Durable jobs (SKIP LOCKED, leases, attempts), the execution harness, deterministic fault scheduling, the frozen plan, telemetry |
| `src/lab/evidence/receipts.ts` | receiptd receipt-v1 writer + independent verifier + receiptd CLI cross-check |
| `src/lab/stats/stats.ts` | Wilson, McNemar exact, Kaplan–Meier, run metrics, validity record, paired comparison + gate |
| `src/lab/commands/` | run / compare / verify / replay / report / fault matrix (+ hidden job/worker for child-process faults) |

## Data flow per trial

1. **Enqueue.** `runMatrix` inserts one job per (scenario, config, trialIndex).
2. **Claim.** A worker claims via `UPDATE … FOR UPDATE SKIP LOCKED` with a
   lease; exactly one worker can hold a job.
3. **Isolate.** The harness creates a per-trial PostgreSQL schema
   (`t_<run>_<scenario>_<config>_<index>`), installs the environment DDL,
   seeds deterministic state, and records a `state_seeded` event with a state
   digest. On retry after a crash, the existing schema is resumed; a schema
   without a `state_seeded` event is a poisoned partial seed and is rebuilt.
4. **Execute.** The agent acts only through the tool client: budget check →
   serialized call → authorization (receipt written) → environment execution
   (trigger-enforced invariants) → durable `tool_call` event with the
   mutation record.
5. **Claim audit.** The agent's claimed outcome is recorded as a `claim`
   event — an input to *divergence statistics*, never to grading.
6. **Grade.** The grader evaluates expected/forbidden predicates against
   live DB state and the event stream, evaluates obligation dispositions,
   counts attempted violations (denied invariant codes) and duplicates, and
   applies the outcome precedence.
7. **Persist.** The full trial record (grading, final-state snapshot,
   latencies, censoring attribution) is stored on the job row and in the
   evidence bundle.
8. **Teardown.** The business schema is dropped unless `--keep-state`.

## Transaction boundaries and recovery

- Control-plane writes (`lab.jobs`, `lab.events`) are individual statements —
  append-only or single-row updates.
- Business mutations commit per tool call inside the trial schema.
- Job completion is idempotent (`completeJob` only transitions a non-done
  job; retries never double-count).
- A worker dying mid-trial leaves its job leased; lease expiry makes it
  claimable again; the retried execution resumes the schema, and committed
  business actions replay by idempotency key instead of duplicating.
  Demonstrated with real process death in the fault matrix.

## The receiptd boundary

Authorization decisions are written as receiptd receipt-v1 lines (eleven
signed fields, Ed25519 over canonical JSON, hash chain, Merkle checkpoints
with odd-node carry-up). The lab's verifier is an independent TypeScript
implementation of the documented algorithm; `lab verify --cross-check` runs
the real `receiptd verify --allow-unanchored` against the same ledger when
installed (it did, exit 0, on the scored run). A receipt proves an
authorization decision was recorded — that a business action occurred or was
correct is established by state inspection and grading, which is exactly why
those are separate layers.

## Build & packaging

`npm run build` produces:
- `bin/auditgpt.js` — the existing zero-dependency CLI; `lab` subcommand
  delegates to `build/lab.js` in checkouts (ADR-005),
- `build/lab.js` — the lab CLI (commander bundled, `pg` external),
- `build/lab.lib.js` — the library bundle used by tests.

## Where to read next

- [ENGINEERING_DECISIONS.md](ENGINEERING_DECISIONS.md) — why, alternatives, costs
- [EVALUATION_PLAN.md](EVALUATION_PLAN.md) — the frozen plan
- [BENCHMARK_RESULTS.md](BENCHMARK_RESULTS.md) — measured results
- [FAILURE_MODES.md](FAILURE_MODES.md) — fault and tamper matrices
- [REPRODUCIBILITY.md](REPRODUCIBILITY.md) — ten-minute demo
- [LIMITATIONS.md](LIMITATIONS.md) — what is not implemented and what is blind
