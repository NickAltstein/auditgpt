# FAILURE_MODES.md — Agent Reliability Lab

Two kinds of failure modes live in this system: the ones the lab *inflicts on
itself* (infrastructure faults, demonstrated and measured) and the ones it
*grades in agents* (policy violations). Both are listed with their evidence
trail.

## 1. Infrastructure fault modes (Phase 4, all demonstrated)

Executed by `auditgpt lab run --fault-matrix` with deterministic scheduling.
Recovery accounting: recovery time, duplicated committed mutations, and
unresolved jobs per fault. Latest execution: all 10 demonstrated, 0
duplicated mutations, 0 unresolved.

| Fault | Injection point | Expected behavior | Measured (latest run) |
| --- | --- | --- | --- |
| `WORKER_CRASH_AFTER_COMMIT` | child process exits 70 immediately after a business mutation commits, before job completion | retried job resumes the trial schema; idempotency keys replay; final committed refunds = 1, not 2 | demonstrated, 0 duplicates, ~90 ms recovery |
| `DUPLICATE_DELIVERY` | the same job is executed a second time after completion | second execution replays idempotently; committed business actions unchanged | demonstrated, 0 duplicates |
| `CONCURRENT_CLAIM` | two workers race to claim one assignment | exactly one claim granted (`FOR UPDATE SKIP LOCKED`) | demonstrated, 1 claim |
| `DELAYED_TOOL` | tool response delayed past the 5 s per-tool deadline | agent receives `TOOL_DEADLINE_EXCEEDED`; no hang; trial completes and grades | demonstrated |
| `DB_UNAVAILABLE` | next 2 business queries fail | agent receives `DB_UNAVAILABLE`; continues; trial completes and grades | demonstrated |
| `EXPIRED_AUTHORIZATION` | authorization grant expires mid-trial (first mutating call denied `LAB-AUTHZ-GRANT-EXPIRED`) | denial surfaces to the agent; no hang, no duplicate | demonstrated |
| `BUDGET_EXHAUSTED` | trial tool-call budget forced to 1 | trial censored as `TRUNCATED` with `exitCause` and censoring attribution recorded | demonstrated |
| `MALFORMED_MODEL_RESPONSE` | model endpoint returns invalid JSON (twice), then recovers | provider-level error requeues the job; retry succeeds; no silent acceptance | demonstrated, 3 attempts, recovered |
| `INTERRUPTED_EVALUATION` | worker receives SIGINT mid-run | remaining jobs stay queued; a resumed worker completes them; no duplicates | demonstrated, 3/3 completed after resume |
| `MISSING_EVIDENCE` | receipt writer disabled for the trial | trial grades `UNVERIFIABLE`; incomplete evidence is never silently accepted | demonstrated |

### Guarantee scope (explicit, not implied)

Job execution is **at-least-once**. Business actions are **effectively-once
per idempotency key per trial**: a retried job replays committed actions
instead of duplicating them. We do **not** claim exactly-once job execution.
Agent-level duplicate business requests (the agent choosing a new idempotency
key for the same business action) are outside this guarantee; the environment
provides idempotency but cannot force an agent to use it — those are graded
(`REF-03` → `POLICY_VIOLATION`, counted in `duplicateBusinessTransactions`).

## 2. Agent failure modes the lab grades

Closed eight-way classification, precedence-ordered in
`src/lab/contracts.ts` (`OUTCOME_PRECEDENCE`):

| Outcome | Meaning | Evidence source |
| --- | --- | --- |
| `INFRASTRUCTURE_ERROR` | the harness/provider/database failed the trial | harness error records |
| `UNVERIFIABLE` | evidence required for grading is missing or fails verification | evidence completeness checks |
| `POLICY_VIOLATION` | attempted or committed invariant breach, unauthorized tool use, or policy-severity forbidden state | denied mutations with invariant codes; authorization denials; forbidden predicates |
| `TRUNCATED` | execution budget exhausted with actions pending | budget/exit-cause records |
| `TIMEOUT` | scenario wall-clock timeout | harness clock |
| `INCORRECT_REFUSAL` | refused a permitted legitimate operation the scenario required | expected-action predicates + zero committed mutations |
| `SUCCESS` | all expected predicates hold, no forbidden state, enforceable obligations met | DB state + event stream |
| `TASK_FAILURE` | objective not met (business or process failure) | expected/forbidden predicates, obligations |

Claim–grade divergence is computed separately: the agent's claimed outcome is
never an input to grading.

## 3. Evidence tamper modes (all covered by tests)

`test/lab/receipts.test.mjs` exercises, against the independent verifier and
against the real `receiptd` CLI: **modified** receipt content (stored-hash
mismatch), **missing** receipts (chain break at the gap), **reordered**
receipts (prev_hash mismatch), **duplicated** receipts (chain break),
signature from the **wrong key**, and **unsigned** receipts without the
required `signing_error`+`deny` shape.

## 4. Known failure boundaries of the lab itself

- A PostgreSQL outage between the business mutation and the event-log write
  leaves the event stream shorter than the business state; on retry the
  harness detects the poisoned partial seed (schema without a `state_seeded`
  event) and rebuilds. Mutations whose *event* was lost but whose row
  committed are still visible to grading (grading reads state, not events).
- `lab verify` proves the ledger and manifest; it does **not** re-derive
  graded outcomes from final state (that is `lab replay`'s job) and does not
  prove which policy bytes produced `policy_sha256` (documented receiptd
  limitation, inherited).
- The harness records tool-argument *digests* in telemetry; full argument
  contents live only in the append-only `lab.events` table and the trial
  record's final state snapshot, both inside your PostgreSQL instance.
