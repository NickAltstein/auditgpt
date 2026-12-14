#!/usr/bin/env node
// scripts/seal.mjs — chain of trust for the lab evidence.
//
//   artifact  = the committed evidence: the authoritative run bundle
//               (lab-results/run-20261213042718/*), the negative-directions
//               measurement JSON, and the sealed-suite manifest.
//   record    = lab-results/seal/SEAL_RECORD.json — carries the full-length
//               sha256 of every artifact file and the aggregate artifactHash.
//               The record does NOT contain its own hash (self-referential);
//               the record's hash is published outward by the attestation.
//   attestation = RESULTS_ATTESTATION.md — a minimal proof document: two
//               full-length hashes (artifactHash, recordHash) and a one-line
//               statement. Authored by the agent that produced the artifact;
//               human attestation is an owner action (see RUNBOOK.md).
//
// Modes:
//   node scripts/seal.mjs            build/refresh the record + attestation
//   node scripts/seal.mjs --verify   verify the artifact against the record
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { labelFor } from './label.mjs';

const sha256 = (p) => createHash('sha256').update(readFileSync(p)).digest('hex');
const RECORD = join('lab-results', 'seal', 'SEAL_RECORD.json');
const ATTEST = 'RESULTS_ATTESTATION.md';

const ARTIFACT_DIRS = ['lab-results/run-20261213042718'];
const ARTIFACT_FILES = ['lab-results/negative-directions.json', 'lab-results/seal/suite-manifest.json', 'lab-results/seal/flake-sweep.json'];

function collectArtifact() {
  const files = [];
  for (const d of ARTIFACT_DIRS) {
    if (!existsSync(d)) { console.error(`SEAL FAIL: artifact dir missing: ${d}`); process.exit(1); }
    for (const f of readdirSync(d).sort()) files.push(join(d, f));
  }
  for (const f of ARTIFACT_FILES) {
    if (!existsSync(f)) { console.error(`SEAL FAIL: artifact file missing: ${f} (run npm run lab:negative && npm run lab:manifest first)`); process.exit(1); }
    files.push(f);
  }
  return files;
}

if (process.argv[2] === '--verify') {
  const rec = JSON.parse(readFileSync(RECORD, 'utf8'));
  const bad = [];
  for (const [p, h] of Object.entries(rec.files)) {
    if (!existsSync(p)) { bad.push(`${p}: MISSING`); continue; }
    if (sha256(p) !== h) bad.push(`${p}: HASH MISMATCH`);
  }
  const agg = Object.values(rec.files).sort().join('\n');
  if (createHash('sha256').update(agg).digest('hex') !== rec.artifactHash) bad.push('artifactHash: AGGREGATE MISMATCH');
  if (bad.length) { console.error('SEAL VERIFY FAILED:\n  ' + bad.join('\n  ')); process.exit(1); }
  console.log(`SEAL VERIFY OK: ${Object.keys(rec.files).length} files match, artifactHash ${rec.artifactHash.slice(0, 16)}… verified`);
  process.exit(0);
}

// Build the record.
const headCommit = spawnSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).stdout.trim();
const files = collectArtifact();
const fileHashes = Object.fromEntries(files.map((p) => [p, sha256(p)]));
const aggregateOf = files.map((p) => fileHashes[p]);
const artifactHash = createHash('sha256').update(aggregateOf.sort().join('\n')).digest('hex');

const record = {
  kind: 'seal-record',
  measuredAt: { headCommit, date: new Date().toISOString() },
  artifactDescription: 'committed run bundle (lab-results/run-20261213042718) + negative-directions measurement + sealed-suite manifest',
  files: fileHashes,
  artifactHash,
  note: 'recordHash (sha256 of this file) is published outward in RESULTS_ATTESTATION.md, never stored here',
};
mkdirSync('lab-results/seal', { recursive: true });
writeFileSync(RECORD, JSON.stringify(record, null, 2) + '\n');
const recordHash = sha256(RECORD);

// Attestation: agent-authored, never claims human provenance.
const attestation = `# RESULTS ATTESTATION

Authored by the agent that produced this artifact. **Human attestation is an
owner action** (see the owner-action list below); no human signature is
recorded here and none is claimed.

Attested statement: the evidence artifact of this repository — the committed
run bundle \`lab-results/run-20261213042718/\`, the negative-directions
measurement \`lab-results/negative-directions.json\`, and the sealed-suite
manifest \`lab-results/seal/suite-manifest.json\` — hashed at head
\`${headCommit}\` has aggregate SHA-256

- artifactHash: \`${artifactHash}\`
- recordHash (of \`lab-results/seal/SEAL_RECORD.json\`): \`${recordHash}\`

Both hashes are published full length. Verify with:

    node scripts/seal.mjs --verify

## Owner actions (the agent cannot do these)

1. \`git push\` — attempted by the agent this round; the exact failure is
   captured in \`lab-results/seal/PUSH_FAILURE_LOG.txt\` (exit 128: no
   credentials in the sandbox).
2. Open the pull request.
3. Let CI run against the pushed branch.
4. Publish the attestation from an account the agent does not control.

Everything else in the chain — artifact, record, this attestation text — is
generated by the agent and verifiable from the repository alone.
`;
writeFileSync(ATTEST, attestation);

console.log(`wrote ${RECORD}`);
console.log(`artifactHash: ${artifactHash}`);
console.log(`recordHash:   ${recordHash}`);
console.log(`wrote ${ATTEST} (agent-authored; human attestation is an owner action)`);
console.log('quote both hashes, full length, in the attestation; re-run scripts/seal.mjs --verify afterwards');
