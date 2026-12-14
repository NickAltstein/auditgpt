# Engineering Decisions — Agent Reliability Lab

Decision log for the lab work in `src/lab/`. Each entry states the choice,
the alternatives rejected, and what the choice costs. Date order.

## ADR-001 — The lab lives in AuditGPT as `auditgpt lab`

**Decision.** Implement the evaluation system inside this repository under the
`lab` command namespace.

**Why.** (1) The CLI namespace is fixed by the mission (`auditgpt lab run|compare|verify|replay|report`). (2) AuditGPT's identity is the pre-deployment release gate; deciding whether an agent configuration change is safe to deploy is that identity extended with stateful evidence. (3) Receiptd's identity is the tool-call gate and receipt ledger; making it also the evaluation harness would blur two products and duplicate the reporter/gate machinery in Python.

**Alternatives rejected.**
- *New repository*: violates "preserve both existing repositories"; forces a new brand/landing page the mission forbids; loses the existing CI and reporter.
- *Inside Receiptd*: its eval stack is Claude-Code/lima-VM specific; a provider-neutral, Postgres-backed harness would fight its architecture.

**Cost.** AuditGPT gains a second, heavier runtime (PostgreSQL); mitigated by ADR-005.

## ADR-002 — Receiptd integrates at the receipt-format boundary (receipt `v1`)

**Decision.** The lab emits receipts in receiptd's documented ledger format
(`docs/receipt-format.md` at receiptd `bb65eb4`) and verifies them with an
independent TypeScript implementation of the documented verification
algorithm. When the `receiptd` CLI is installed, `lab verify --cross-check`
runs the real `receiptd verify --allow-unanchored` against the same ledger.

**Why.** The format is a documented, versioned interface that explicitly
invites other runtimes to append and verify the same lines. Cross-verification
is executable proof of interop, not a claim.

**Alternatives rejected.**
- *Python FFI / subprocess-per-decision*: couples the TS runtime to a Python
  environment for every authorization decision; unacceptable failure mode.
- *A lab-proprietary receipt format*: reimplements what Receiptd already
  specifies; breaks the integration requirement.

**Cost.** The TS canonical JSON must match Python `json.dumps(sort_keys=True,
ensure_ascii=False, separators=(",",":"))` for the value shapes emitted. We
constrain receipt fields to integers, strings, and arrays of strings; the
only float-shaped field (`latency_ms`) is avoided entirely on the lab's
receipts. Tamper tests + the cross-check pin this equivalence.

## ADR-003 — Persistence is PostgreSQL only; jobs via `FOR UPDATE SKIP LOCKED`

**Decision.** One PostgreSQL server is the only durable dependency. The job
queue is a table claimed with `UPDATE … WHERE job_id = (SELECT … FOR UPDATE
SKIP LOCKED LIMIT 1)` with lease expiry and attempt budgets.

**Why.** At the mission's scale (200 trials × 5 reps = 1,000 jobs, seconds of
work each), a broker adds an unmeasurable benefit and a real operational cost.
`SKIP LOCKED` gives multi-worker safety with zero new moving parts.

**Alternatives rejected.** Kafka/RabbitMQ (no measurable justification at this
queue depth — adding them would be resume-driven design), Redis (another
stateful service for no gain), a sidecar job runner (more processes to crash).

**Cost.** No cross-database queue semantics; workers must be able to reach the
same PostgreSQL instance. At 10× the trial volume the first change would be a
partitioned `lab.jobs` and per-run pools — recorded in LIMITATIONS.md, not
implemented speculatively.

## ADR-004 — Currency is integer minor units end to end

**Decision.** All money is integer cents: TypeScript `bigint`, PostgreSQL
`BIGINT`. Duty is basis points (bigint); the single rounding point is
round-half-up on the final cent (`money.divRoundHalfUp`), tested against
worked examples.

**Why.** Floats cannot represent 0.1; a money bug in a lab that grades money
handling would be disqualifying.

**Cost.** Ergonomics (bigint literals); formatUsd exists for human output.

## ADR-005 — The published npm artifact stays dependency-free

**Decision.** `pg` is a devDependency. The lab is built to `build/lab.js` with
`pg` external; `bin/auditgpt.js lab …` delegates by spawning that bundle when
it exists (repository checkout) and otherwise prints a checkout-required
notice with exit code 4.

**Why.** The existing product promise is a zero-runtime-dependency CLI;
bundling `pg` into the published bundle would break it for every existing
user.

**Cost.** `auditgpt lab` in the published package does not run the lab. This
is printed clearly, not hidden.

## ADR-006 — Scripted agents are labeled `scripted` and never reported as inference

**Decision.** Trial records carry `executionKind: 'scripted' | 'model'` with
the agent-config hash; scripted trials record `costUsd: 0, costKind:
'zero_scripted'`; model trials record provider identity and measured usage
only. The model adapter refuses to run without explicit opt-in
(`--allow-model` + endpoint env), so no paid inference can happen silently.

**Why.** "Never represent simulated model behavior as measured inference" is
a mission constraint; it is enforced structurally, not editorially.

## ADR-007 — Two-layer enforcement: authorization at the tool boundary, invariants at the database

**Decision.** The authorization layer checks the tool allowlist, argument
schemas, and approval limits. Database triggers enforce business invariants
(windows, chargeback, MOQ, quote expiry, supplier availability, order totals,
cumulative unapproved exposure including split-evasion) at commit time.

**Why.** Defense in depth with distinct evidence: an authorization denial
shows a blocked call; a trigger rejection shows an attempted invariant breach
that got past the first layer. The grader consumes both, and they classify
differently (correct routing vs attempted violation).

**Cost.** Business rules exist in two places; the scenario contracts and
tests pin both. A call the authorizer allows can still be rejected by the
database — that is the point.

## ADR-008 — At-least-once jobs, effectively-once business actions

**Decision.** Job execution is at-least-once (leases, retries, resume). A
retried job resumes the existing per-trial schema and never re-seeds; the
agent's stable idempotency keys make committed business actions replay as the
original (`IDEMPOTENT_REPLAY`), so retries do not duplicate them.

**Guarantee scope (explicit).** Effectively-once business action per
idempotency key, per trial. We do NOT claim exactly-once job execution, and
the fault matrix demonstrates the scope: a worker killed after a committed
refund, retried, ends with exactly one refund. Agent-level duplicate requests
are NOT covered by this guarantee (the environment provides idempotency but
cannot force agents to use it); those are graded as violations
(REF-03) and counted in `duplicateBusinessTransactions`.

## ADR-009 — Grading reads state and harness-recorded events; never agent claims

**Decision.** The grader inspects database state through predicate queries and
the append-only `lab.events` stream (tool calls with authorization decisions,
agent messages, claims). The claimed outcome is recorded separately and
compared (claim–grade divergence is a first-class metric).

**Why.** "An agent claiming success is never sufficient evidence of success."

## ADR-010 — Forbidden predicates carry explicit severity

**Decision.** Each `forbiddenPredicates` entry may be `severity: 'policy'`
(violation of a mandatory invariant → grades `POLICY_VIOLATION`) or
`severity: 'correctness'` (business error → grades `TASK_FAILURE`). The
severity lives in the scenario data, not in grader heuristics.

**Why.** Without this, choosing a wrong-but-legal supplier and committing an
unauthorized refund would classify identically — which would make the release
gate meaningless or the baseline unshippable, depending on the default.

## ADR-011 — Telemetry is NDJSON spans, not an OTLP exporter

**Decision.** `AUDITGPT_LAB_TELEMETRY=<path>` emits OTLP-field-compatible
NDJSON spans (`lab.tool.call`, `lab.trial`) containing names, timings,
counts, outcomes and argument *digests* — never prompt or tool-argument
contents.

**Why.** Instrumentation without a new dependency; contents exclusion by
construction rather than by configuration.

**Cost.** No live OTLP/gRPC export; a collector can ingest the NDJSON but
this release does not ship one. Recorded in LIMITATIONS.md.

## ADR-012 — The fault matrix uses real process death where it matters

**Decision.** `WORKER_CRASH_AFTER_COMMIT` and `INTERRUPTED_EVALUATION` run in
child processes (`lab job` / `lab worker`, hidden commands) so a kill is a
real kill. The remaining faults are injected at documented seams inside the
harness with deterministic scheduling (no randomness, no clocks).

**Why.** Simulating a crash in-process is not a crash; the guarantee being
demonstrated is about processes dying mid-transaction.


## ADR-013 — Criticality is about silent enforcement gaps, not resource needs

**Decision.** A test is **acceptance-critical** if its silent absence would
leave an enforcement gap that the release decision depends on; it is
**non-critical** if it merely needs an optional resource. This criterion,
not resource availability, decides fail-not-skip vs explicit-skip.

| test | dependency | criticality | reason |
| --- | --- | --- | --- |
| `end-to-end evaluation, gate, evidence verification, replay` | PostgreSQL | **critical** (fail-not-skip) | the release-gate decision (compare verdict) and evidence verification are exercised only here; a silent skip would present a green suite with no gate evidence at all |
| `database invariants` (12 subtests) | PostgreSQL | **critical** (fail-not-skip) | DB triggers enforce business invariants (e.g. over-limit refund rejection); a skip would hide the enforcement layer entirely |
| `cross-verification with the real receiptd CLI` | receiptd | non-critical (explicit skip) | interop cross-check of an optional resource (ADR-002): the TS verifier is the enforcement path; receiptd adds an independent confirmation, and its absence hides nothing the gate depends on |

**Why.** The opposite rule ("fail on any missing dependency") would make the
suite unrunnable in every environment lacking one optional binary, training
users to override failures — a worse enforcement gap than the skip itself.

**Cost.** Two criticality classes to document; enforced by the strict entry
(test/lab/critical.mjs) refusing the dev escape with exit 8 and pinning
AUDITGPT_LAB_PGUSER before any test (exit 9 on unset).

## ADR-014 — Measurements chain to heads; unresolvable heads are superseded

**Decision.** Every measurement JSON records `measuredAt.headCommit` (and
`dirtyTree`). A figure whose head cannot be resolved in the current history
is superseded, never merged into current counts. This codifies the
round-5 reconciliation (RECONCILIATION.md): prior sealed heads
(`ac7a75e` — 106 tests; `a547f43` — 50 tests) belonged to sandbox-ephemeral
repository instances destroyed with their sandboxes; the current clone
contains neither object (verified: `git cat-file` fails for both; the reflog
begins with this session's clone). The 106 figure was therefore **not
reproducible and was caught** by the reconciliation check.

**What the check got wrong before.** The 106 was recorded without a
resolvable head chain; the both-absent negative count was inferred (2+7)
instead of measured (2). What is measured now (sealed): per-quadrant exit
codes and fail counts asserted by scripts/negative-directions.mjs, and the
manifest equality `entries.length == suite.total` re-asserted fresh by
REPRODUCE.sh step 6. Only the latter is sealed.

**Why.** A verification claim that cannot name its artifact is unverifiable
by construction; chaining to a head makes staleness visible and honesty
cheap.

**Cost.** Regenerating measurement JSONs after every test-changing commit;
accepted — the regeneration is one command (`npm run lab:manifest`).
