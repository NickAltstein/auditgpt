# RECONCILIATION — test counts across sealed heads

## What is being reconciled

The prior sealed record (rounds 3–4) named sealed head `ac7a75e` and recorded
**106 tests**. This round's strict suite measures **50 tests**. Three
explanations were offered; all three were tested against the repository, and
the verdict below is established by evidence, not chosen.

## Evidence (commands and observed output, this sandbox)

1. `git cat-file -t ac7a75e` →
   `fatal: Not a valid object name ac7a75e` — the prior sealed head is not an
   object of this repository.
2. `git cat-file -t a547f43bb9d9cfb59b89122a11f1f460c74316cb` →
   `fatal: git cat-file: could not get object info` — this round's own first
   measurement commit is equally unreachable.
3. `git reflog` (complete):
   `HEAD@{7}: clone: from https://github.com/NickAltstein/auditgpt.git`
   followed by exactly six `commit:` entries (`dca2011`, `5e790e8`,
   `73a3bbb`, `e5c66c2`, `9cfd73f`, `1e59798`). Every reachable commit was
   created **inside the current sandbox session**; nothing was restored from
   a prior instance.
4. `git fsck --lost-found` → no dangling objects; the prior instances'
   objects are not recoverable here.
5. The transport bundles published by prior rounds
   (`download/transport/*.bundle`) no longer exist on disk; `download/`
   holds only `AGENT_RELIABILITY_LAB_STATUS.md` and `README.md`.

## Verdict (stated plainly)

**The 106 figure was not reproducible, and it was caught.** Neither the
branch-history explanation nor the reconstruction explanation captures the
root cause alone: the repository is **sandbox-ephemeral**. Prior sessions'
sealed heads (`ac7a75e` with 106, `a547f43` with 50) belonged to repository
instances that were destroyed with their sandboxes; the current clone never
contained them. A count that no object in the artifact can re-derive is the
exact defect the manifest-count-equality rule and `measuredAt.headCommit`
chaining exist to catch. The catch is worth more than the count: from now on
every measurement JSON carries `measuredAt.headCommit`, and any figure whose
head cannot be re-derived is superseded, not cited.

## Ruling on authority

- No prior sealed evidence has been deleted; it is superseded, not retracted.
- RESULTS.md heads govern the rounds that produced them.
- Until an owner-side transport succeeds (see TRANSPORT.md), the sealed
  chain of this lineage exists only inside the sandbox — which is exactly
  why transport is the round's first action, not an afterthought.

## Addendum (round 5, first remote contact): transport facts revise this record

On 2026-12-14 the GitHub plugin became available and the remote was read
for the first time from this lineage. Findings that revise the record
above:

- The remote branch `feat/agent-reliability-lab` carries THREE commits
  beyond the shared base (`6cc512a`, `ffa3372`, `18b19e8`, 2026-12-13,
  TypeScript-era): a prior sandbox instance DID transport a partial
  lineage. "No transport" was true only of the current session's lineage.
- `ac7a75e` (106 tests) remains unresolved on the remote — the figure
  stays superseded.
- The current lineage and the remote tip have diverged; transport of the
  full measured tree is being handled as a whole-tree operation (see
  TRANSPORT.md and the owner-side bundle path), never as a partial
  overlay — a partial tree would be one nobody measured.
