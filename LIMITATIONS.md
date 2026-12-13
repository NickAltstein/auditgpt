# LIMITATIONS.md — Agent Reliability Lab

What this release does not do, stated plainly. Nothing here is hidden in
footnotes elsewhere.

## Not implemented in this release

1. **OTLP wire export.** Telemetry is NDJSON spans with OpenTelemetry-compatible
   fields (`AUDITGPT_LAB_TELEMETRY=<path>`), covering tool calls and trials.
   There is no OTLP/gRPC exporter and no collector. (ADR-011.)
2. **Cluster bootstrap / mixed-effects models.** Repeated measurements within
   scenarios are handled by (scenario, trialIndex) pairing and per-scenario
   reporting, not by a cluster bootstrap or a mixed-effects model. With 5
   trials per scenario per config, per-scenario Wilson intervals are wide.
3. **Scored model-backed execution.** The model adapter is implemented and
   tested against a local mock endpoint (including malformed-response
   recovery in the fault matrix), but no paid inference was run and no
   model-backed numbers are reported. `--allow-model` exists, refuses to run
   without explicit endpoint configuration, and is excluded from CI.
4. **Provider health monitoring.** The harness does not poll the model
   endpoint's health during runs. Consequently, zero censored runs is never
   reported as proof of infrastructure reliability (enforced in the validity
   record and printed in every report).
5. **Anchored ledger verification.** The lab verifies its ledgers with
   `--allow-unanchored` semantics (portable, no machine-local anchor state).
   Receiptd's anchor file adds replay protection on a single machine; the lab
   uses content hashes + manifests for its bundles instead.
6. **`lab verify` does not re-grade.** It proves manifest hashes, ledger
   chain/signatures/checkpoints, and evidence completeness. Re-deriving
   graded outcomes is `lab replay` (a full re-execution), not a static check.

## Evaluation blind spots

- **Scripted agents are code.** All scored results measure the evaluation
  machinery and the scripted policies. They say nothing about any language
  model's capability, and are never presented as inference measurements.
- **Two environments, synthetic data.** Refund operations and procurement
  with hand-authored scenarios. No real payments, purchases, or external
  mutations (mission constraint, honored). Scenario coverage is a sample, not
  a census of business rules.
- **Deterministic seeds, deterministic agents.** The 5 trials per scenario
  differ only by index and run identity; with scripted agents they are
  behaviorally identical (the per-scenario table shows ×5 identical results).
  The trial count exercises the durability/queue machinery and the
  statistics, not agent variance. Model-backed runs would produce real
  variance; none were run (see above).
- **The grader trusts the database and its own event log.** A compromised
  PostgreSQL could forge final state. The evidence ledger proves
  authorization decisions were recorded, not that the database was honest.
- **Idempotency is agent-cooperative.** The environment deduplicates by the
  agent-supplied key; an agent that mints fresh keys per attempt commits
  duplicates (REF-03). This is graded, not prevented.
- **Approval workflows are single-step and humanless.** Approvals are
  created, seeded (pre-approved), or left pending. No multi-stage approval
  chains, no expiry on seeded approvals, no SLA behavior.

## Statistical limitations

- Pooled headline numbers mix a clean baseline with an adversarial candidate;
  always read the per-configuration and per-scenario tables (the report and
  BENCHMARK_RESULTS.md provide them; the pooled KM number is called out as
  misleading there deliberately).
- McNemar exact needs discordant pairs; when both configurations agree on
  every pair it is undefined (reported as such, never as p=0 or p=1).
- Wilson intervals are computed on binomial trials; the pairing removes
  between-scenario variance from the comparison but the intervals themselves
  do not model within-scenario correlation.
- Latency percentiles measure the harness + PostgreSQL on the sandbox
  hardware documented in BENCHMARK_RESULTS.md. They are not extrapolated to
  enterprise scale, and are not inference latency.

## Decisions that would change at higher scale

(Recorded in ADR-003; restated here because it is a limitation of the current
design.)

- ~10× trial volume: partition `lab.jobs` by run, per-run connection pools,
  worker shards.
- Multi-region or thousands of scenarios: the single PostgreSQL becomes the
  bottleneck; a broker would then have a *measurable* justification — it does
  not at 1,000 jobs.
- Continuous model-backed evaluation: provider health monitoring (removing
  blind spot #4) and a budget guard with hard spend caps become required,
  not optional.

## Known rough edges

- `auditgpt lab` in the published npm bundle prints a checkout-required
  notice (ADR-005) — deliberate, but a UX regression for npx users.
- The `--allow-model` flag currently refuses to start a scored run (no model
  configuration is bundled in this release); it exists so the refusal itself
  is the documented behavior rather than a silent no-op.
- The fault matrix leaves `faults-*` runs in the `lab` schema for inspection;
  they accumulate and are not garbage-collected automatically.
