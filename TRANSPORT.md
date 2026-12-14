# TRANSPORT — status of moving the artifact out of the sandbox

This document is written the moment the transport channel changed: the
GitHub plugin became available in round 5 (authenticated as the repository
owner, `NickAltstein`), and read access to the remote was exercised
immediately. It revises the transport claims of all prior rounds and states
exactly what has and has not crossed.

## Facts established on first contact with the remote (2026-12-14)

1. `feat/agent-reliability-lab` on the remote is at `18b19e8` — **three
   commits beyond the shared base `3bc818f`**: `6cc512a` (versioned
   evaluation contracts, integer money), `ffa3372` (environment contract,
   fail-closed authorization), `18b19e8` (PostgreSQL access layer, scenario
   registry, grader), authored 2026-12-13 04:32–04:38.
   **A prior sandbox instance did transport 3 commits.** The blanket claim
   "the artifact has not left the sandbox" was true for the current
   session's lineage only, and is hereby revised.
2. The sealed head of rounds 3–4 (`ac7a75e`, recorded 106 tests) is still
   **not found** on the remote (`git cat-file` fails locally; the remote
   branch history contains no such commit). Its 106 figure remains
   unverifiable — see RECONCILIATION.md.
3. The current sandbox lineage (8 commits on top of `3bc818f`, head
   `8306d3e`, JS/TS lab with 50-test sealed suite, discipline layer, seal
   chain) has **diverged** from the remote tip: the remote 3 commits are
   sibling versions of the same features with different file contents.
   A fast-forward push is impossible; a force-push would destroy the prior
   lineage's work and is ruled out.

## What the plugin CAN move (and this PR does)

Small text payloads. This PR carries the round-5 bridge documents
(`TRANSPORT.md`, `RECONCILIATION.md`) onto a branch
(`feat/agent-reliability-lab-r5`) created from the remote tip, preserving
both lineages. Nothing else is asserted by this PR.

## What the plugin CANNOT move this round (and why)

The full sandbox tree is 3.44 MB, of which:

| part | size | why it is hard |
| --- | --- | --- |
| `lab-results/run-20261213042718/receipts.jsonl` | 1,007,501 B | sealed evidence; inline transfer (~400K tokens) exceeds the channel |
| `lab-results/run-20261213042718/trials.jsonl` | 443,001 B | same |
| `bin/auditgpt.js` | 683,350 B | generated bundle; reproducible via `npm run build`, but the measured tree contains it |
| `assets/logo-*.png` | 641 KB | binary; the plugin's text channel would corrupt it |

The transport of the full measured tree must not be partial: shipping the
50-test suite or the discipline layer onto the remote TS-era tree would
create a tree nobody measured — the exact defect the discipline exists to
prevent. The tree crosses whole or not at all.

## The owner-side path (one command chain, credentials the owner has)

A verified git bundle of the complete lineage was exported from the sandbox
(`auditgpt-lab-r5.bundle`, 304 KB, contains
`8306d3efeb3d591a47c61de732bbd3a3b8244b80` at
`refs/heads/feat/agent-reliability-lab`, requires base `3bc818f` — present
on this remote):

```sh
git fetch /path/to/auditgpt-lab-r5.bundle \
    'refs/heads/feat/agent-reliability-lab:refs/heads/lab-sandbox-r5'
git push origin lab-sandbox-r5
```

That single push transports the entire measured artifact — sealed suite,
discipline layer, seal chain, evidence — under a branch name that touches
neither existing lineage. `REPRODUCE.sh` in that tree re-verifies all 10
steps end to end.

## Updated owner-action list

1. ~~`git push`~~ — replaced by: **merge or push `lab-sandbox-r5`** per the
   bundle path above (or resolve the divergence deliberately), plus merge
   this bridge PR.
2. Open/merge the PRs so CI runs against the transported trees.
3. Publish the attestation from an account the agent does not control.

The exact first-contact failure of the original `git push` attempt remains
on file in the sandbox lineage:
`lab-results/seal/PUSH_FAILURE_LOG.txt` (exit 128, credential prompt
unavailable).
