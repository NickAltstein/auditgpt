# RUNBOOK — Agent Reliability Lab evidence and operations

This runbook tells an operator what is authoritative, what is derived, what
may be published, and by whom. It complements
[REPRODUCIBILITY.md](REPRODUCIBILITY.md) (the reproduction path),
[RESULTS.md](RESULTS.md) (the sealed measurements) and
[RECONCILIATION.md](RECONCILIATION.md) (the count reconciliation across
sandbox-ephemeral sealed heads).

## Evidence sources — what is authoritative

**The committed evidence bundle is authoritative:
`lab-results/run-20261213042718/`** (`manifest.json`, `receipts.jsonl`,
`trials.jsonl`, `comparison.json`, `report.md`, `NOTE.md`).

The seal archive (`lab-results/seal/`) contains **derived records only**:
the sealed-suite manifest (`suite-manifest.json`), the chain-of-trust record
(`SEAL_RECORD.json`), and the captured transport failure
(`PUSH_FAILURE_LOG.txt`). It must never contain copies of run evidence —
REPRODUCE.sh step 8 asserts this.

REPRODUCE.sh (step 8) asserts: if any evidence file were duplicated between
the authoritative bundle and the seal dir, reproduction FAILS; the current
rule is "bundle authoritative, seal derived-only".

## Chain of trust

```
artifact (committed run bundle + measurement JSONs)
   └─ SEAL_RECORD.json        sha256 of every artifact file + artifactHash
        └─ RESULTS_ATTESTATION.md   quotes artifactHash + recordHash, full length
             └─ owner publishes from an account the agent does not control
```

- The record never contains its own hash (self-reference cannot converge).
- The attestation is **agent-authored**: it states who wrote it and that
  human attestation is an owner action. It does not synthesize a human
  signature — a false provenance claim is worse than no claim.
- Verify at any time: `node scripts/seal.mjs --verify`.

## Owner actions (the agent cannot do these)

1. `git push` — attempted by the agent this round; the exact failure
   (`could not read Username for 'https://github.com': No such device or
   address`, exit 128) is captured in
   `lab-results/seal/PUSH_FAILURE_LOG.txt`.
2. Open the pull request.
3. Let CI run against the pushed branch.
4. **Publish the attestation from an account the agent does not control.**

## Measurement regeneration rules

- After every commit that adds, removes, or changes a test:
  `npm run lab:manifest` (count equality re-asserted), then
  `npm run lab:negative` and `npm run lab:seal`.
- Every measurement JSON records `measuredAt.headCommit` (+ `dirtyTree`).
  A figure whose head does not resolve to the current history is
  **superseded**, never merged (see RECONCILIATION.md for the precedent).
- The flake sweep claim ("0 flakes") is a claim about the sealed head named
  in the sweep output, re-run at that head — not inherited from any prior
  instance.

## Reproduction

```sh
npm install && npm run build
./REPRODUCE.sh          # 10 steps, exits non-zero on first mismatch
```

Step 10 rehearses the `AUDITGPT_LAB_PGUSER`-unset fail-fast; step 9 the
dev-escape refusal; step 5 the four-quadrant negative directions; step 6 the
manifest count equality re-asserted fresh against the committed manifest.

`REPRODUCE.sh` refuses to run (exit 8) when the `receiptd` shape differs from
the pinned one. Run with `receiptd` removed from `PATH` for the
`receiptd`-absent shape; use `--record` to opt into a different shape
explicitly.
