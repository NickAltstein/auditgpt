# Evidence bundle note

This directory is the record of scored run `run-20261213042718`
(see ../../BENCHMARK_RESULTS.md). Two files are NOT committed because of
transfer size:

- `receipts.jsonl` (~984 KB) — the receiptd receipt-v1 ledger. Receipts carry
  timestamps and per-run Ed25519 keys, so this file is inherently
  non-reproducible byte-for-byte; every run generates a fresh, valid ledger.
- `trials.jsonl` (~440 KB) — the 200 trial records including final-state
  snapshots.

Both are regenerable in seconds: `auditgpt lab run --trials 5` produces a new
bundle whose graded outcomes are identical (verified by `lab replay` on this
run: REPLAY VERIFIED, 200/200 identical — see BENCHMARK_RESULTS.md), and the
CI workflow (.github/workflows/lab-ci.yml) uploads the complete bundle of
every run as an artifact.

`manifest.json` and `comparison.json` are committed as the tamper-evident
record of this specific execution; `manifest.files[].sha256` gives the
digests of the two excluded files as executed, so a regenerated ledger will
differ (new keys, new timestamps) while the graded-outcome content it
evidences is deterministic.
