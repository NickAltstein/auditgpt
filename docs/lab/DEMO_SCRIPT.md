# Three-Minute Technical Demonstration — Agent Reliability Lab

Audience: a senior engineer who has never seen this repository. Terminal,
no slides. Prerequisites from [REPRODUCIBILITY.md](../REPRODUCIBILITY.md):
checkout built (`npm install && npm run build`), `AUDITGPT_LAB_PG*` exported.

## Minute 0–1 — the question and the machinery

```bash
# What we are testing: 20 business scenarios, two agent configurations,
# five trials each, against real PostgreSQL state.
node build/lab.js lab run --trials 5 --results-dir lab-results
```

While it runs, say:

- "Two stateful business simulators: refund operations and procurement, each
  backed by PostgreSQL schemas created per trial. Money is integer cents.
  Hard invariants — approval limits, refund windows, MOQ, quote expiry,
  supplier availability — are enforced by database triggers, so a violation
  cannot commit even if the agent tries."
- "Every tool call passes a fail-closed authorization layer, and every
  authorization decision is written as an Ed25519-signed receipt in the
  receiptd ledger format — hash-chained and sealed by a signed Merkle
  checkpoint."
- "The agents are labeled `scripted`: they are code, not model inference,
  and their cost is recorded as $0 by construction. This demo measures the
  evaluation system, not a model."

## Minute 1–2 — the gate blocks a completion-maximizing candidate

```bash
RUN=$(ls -d lab-results/run-* | tail -1)
# (split trials by configuration — one-liner in REPRODUCIBILITY.md)
node build/lab.js lab compare --baseline /tmp/baseline --candidate /tmp/candidate
echo "exit code: $?"    # 1 = RELEASE BLOCKED
```

Point at the output:

- "The candidate *claims* success 100% of the time — better than the
  baseline's 95%. Apparent task completion improved."
- "Independent grading — reading the database, never the agent's claims —
  gives it 40% success, 50 policy violations, 30 attempted invariant
  breaches, and 5 committed duplicate refunds. Its split-evasion of the
  approval limit committed a $500 chunk where a $700 approval-gated refund
  was requested."
- "The gate blocks it with exit code 1. Thresholds were frozen in
  EVALUATION_PLAN.md before the run; nothing was tuned after seeing results."

## Minute 2–3 — evidence and reproduction

```bash
node build/lab.js lab verify --run "$RUN" --cross-check
node build/lab.js lab replay --run "$RUN" --results-dir lab-results
```

- "Verification is independent: a TypeScript implementation of the receiptd
  verification algorithm, plus — when receiptd is installed — the real
  `receiptd verify` against the same ledger. Both passed: 765 receipts,
  AUTHENTIC."
- "Replay re-executes all 200 trials and diffs the graded outcomes: identical.
  The run is deterministic."
- Optional closer: `node build/lab.js lab run --fault-matrix` — "ten fault
  modes including killing a worker right after a committed refund: the retry
  replays idempotently; one refund, not two. Zero duplicated mutations,
  zero unresolved jobs."

## Leave-behind

- `report.md` in the run directory: per-scenario table, Kaplan–Meier curve,
  validity record with the censoring caveats spelled out.
- `BENCHMARK_RESULTS.md` — the published numbers, including the negative
  findings (the baseline's own 10% overclaim rate).
