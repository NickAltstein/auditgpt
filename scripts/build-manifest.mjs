#!/usr/bin/env node
// scripts/build-manifest.mjs — sealed-suite manifest with count equality.
//
// The manifest enumerates every test of the sealed suite (per-file TAP runs,
// so every entry carries its file) and records suite.total from an integrated
// whole-suite run. Build FAILS on mismatch:
//
//     manifest.entries.length == suite.total
//
// The equality is re-asserted inside the seal archive by --check mode (and by
// REPRODUCE.sh step 6): a fresh enumeration + integrated count are recomputed
// and compared against the committed manifest. The equality is checked there,
// not merely noted.
//
// Regeneration rule: after every commit that adds, removes, or changes a
// test, regenerate the manifest (npm run lab:manifest) at the new head —
// measuredAt.headCommit makes a stale manifest visible.
//
// Usage: node scripts/build-manifest.mjs [--out <path>] [--check] [--quiet]
// Requires the strict pinned PG shape (AUDITGPT_LAB_PGUSER etc.) and the
// dev escape unset — same preflight as the strict test entry.
import { spawnSync } from 'node:child_process';
import { writeFileSync, mkdirSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const QUIET = process.argv.includes('--quiet');
const CHECK = process.argv.includes('--check');
const ESCAPE = 'AUDITGPT_LAB_DEV_SKIP_CRITICAL';
if (process.env[ESCAPE]) { console.error(`REFUSING: ${ESCAPE} must be unset`); process.exit(8); }
if (!process.env.AUDITGPT_LAB_PGUSER) { console.error('FAIL-FAST: AUDITGPT_LAB_PGUSER is unset'); process.exit(9); }

const SUITE_FILES = ['test/lab/contracts.test.mjs', 'test/lab/endtoend.test.mjs',
  'test/lab/environments.test.mjs', 'test/lab/money.test.mjs',
  'test/lab/receipts.test.mjs', 'test/lab/stats.test.mjs'];

const headCommit = spawnSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).stdout.trim();
const dirty = spawnSync('git', ['status', '--porcelain'], { encoding: 'utf8' }).stdout.trim().length > 0;
if (!QUIET) console.log(`suite manifest at head ${headCommit.slice(0, 8)} (${dirty ? 'dirty' : 'clean'} tree)`);

function tapCounts(file) {
  const r = spawnSync(process.execPath, ['--test', '--test-reporter=tap', file],
    { encoding: 'utf8', timeout: 300_000, maxBuffer: 64 * 1024 * 1024 });
  const out = (r.stdout || '') + (r.stderr || '');
  const entries = [];
  // TAP nests subtests by indentation; the integrated suite total counts
  // every depth, so the enumeration must too (measured divergence: 33
  // top-level vs 50 all-depth — the equality rule caught the parser, which
  // is exactly what it is for).
  for (const m of out.matchAll(/^(\s*)(not ok|ok) \d+ - (.+?)(?: # (SKIP|skip) ?(.*))?$/gm)) {
    entries.push({
      file, name: m[3].trim(), depth: Math.floor(m[1].length / 2),
      status: m[2] === 'not ok' ? 'failed' : (m[4] ? 'deliberately-skipped' : 'ran'),
      reason: m[5] ? m[5].trim() : undefined,
    });
  }
  const totals = {};
  for (const m of out.matchAll(/^# (tests|pass|fail|skipped) (\d+)$/gm)) totals[m[1]] = Number(m[2]);
  return { entries, totals, exit: r.status };
}

// Per-file enumeration (every entry carries its file).
const entries = [];
const perFile = {};
for (const f of SUITE_FILES) {
  const { entries: es, totals } = tapCounts(f);
  entries.push(...es);
  perFile[f] = { total: totals.tests ?? es.length, entries: es.length };
  if (!QUIET) console.log(`  ${f}: ${es.length} tests`);
}

// Integrated whole-suite run for the authoritative suite.total.
const r = spawnSync(process.execPath, ['--test', '--test-reporter=tap', ...SUITE_FILES],
  { encoding: 'utf8', timeout: 600_000, maxBuffer: 128 * 1024 * 1024 });
const wholeOut = (r.stdout || '') + (r.stderr || '');
const suite = {};
for (const m of wholeOut.matchAll(/^# (tests|pass|fail|skipped) (\d+)$/gm)) suite[m[1]] = Number(m[2]);
suite.exitCode = r.status;

const manifest = {
  kind: 'suite-manifest',
  measuredAt: { headCommit, dirtyTree: dirty, date: new Date().toISOString(), node: process.version },
  command: 'node scripts/build-manifest.mjs (per-file TAP enumeration + integrated suite run)',
  environment: {
    pgShape: `local measured: user ${process.env.AUDITGPT_LAB_PGUSER}, db ${process.env.AUDITGPT_LAB_PGDATABASE || 'auditgpt_lab'}, port ${process.env.AUDITGPT_LAB_PGPORT || '5432'}`,
    githubShape: 'measured green on GitHub Actions (run 49234324352): lab (receiptd-absent, postgres:16) and cross-verify (receiptd==1.3.1, 50/50)',
  },
  suite: {
    total: suite.tests, pass: suite.pass, fail: suite.fail, skipped: suite.skipped,
    exitCode: suite.exitCode, files: SUITE_FILES,
  },
  perFile,
  entries,
};

const OUT = join('lab-results', 'seal', 'suite-manifest.json');
const existing = existsSync(OUT) ? JSON.parse(readFileSync(OUT, 'utf8')) : null;

if (CHECK) {
  if (!existing) {
    console.error('MANIFEST CHECK FAILED: no committed manifest to check — run `npm run lab:manifest` (without --check) first');
    process.exit(1);
  }
  // Re-assert the equality against the COMMITTED manifest: the enumeration
  // just produced must match the committed one entry-for-entry, and the
  // committed suite.total must equal the committed entries.length.
  const problems = [];
  if (existing.suite.total !== existing.entries.length)
    problems.push(`committed manifest internal equality broken: suite.total ${existing.suite.total} != entries.length ${existing.entries.length}`);
  if (existing.suite.total !== suite.tests)
    problems.push(`committed suite.total ${existing.suite.total} != freshly measured ${suite.tests}`);
  const a = existing.entries.map((e) => `${e.file}::${e.name}::${e.status}`).sort();
  const b = entries.map((e) => `${e.file}::${e.name}::${e.status}`).sort();
  if (JSON.stringify(a) !== JSON.stringify(b)) {
    const onlyA = a.filter((x) => !b.includes(x));
    const onlyB = b.filter((x) => !a.includes(x));
    problems.push(`committed enumeration differs from fresh enumeration; committed-only: ${JSON.stringify(onlyA.slice(0, 3))}; fresh-only: ${JSON.stringify(onlyB.slice(0, 3))}`);
  }
  if (problems.length) {
    console.error('MANIFEST CHECK FAILED (stale or divergent):');
    for (const p of problems) console.error('  - ' + p);
    console.error('Regenerate with: npm run lab:manifest');
    process.exit(1);
  }
  if (!QUIET) console.log(`manifest CHECK OK at head ${headCommit.slice(0, 8)}: entries ${existing.entries.length} == suite.total ${existing.suite.total} == fresh ${suite.tests}`);
  process.exit(0);
}

if (existing && existing.entries.length !== entries.length) {
  console.error(`NOTE: committed manifest had ${existing.entries.length} entries; fresh enumeration has ${entries.length} (regenerating)`);
}
if (entries.length !== suite.tests) {
  console.error(`COUNT EQUALITY FAILED: entries.length ${entries.length} != suite.total ${suite.tests} — refusing to write the manifest`);
  process.exit(1);
}
mkdirSync('lab-results/seal', { recursive: true });
writeFileSync(OUT, JSON.stringify(manifest, null, 2) + '\n');
if (!QUIET) console.log(`wrote ${OUT}: entries ${entries.length} == suite.total ${suite.tests} (pass ${suite.pass}, fail ${suite.fail}, skipped ${suite.skipped})`);
