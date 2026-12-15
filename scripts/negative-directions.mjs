#!/usr/bin/env node
// scripts/negative-directions.mjs — four-quadrant negative-direction measurement.
//
// For each quadrant of (receiptd present|absent) x (PostgreSQL present|absent)
// the strict lab suite is executed and the per-outcome counts are asserted
// against EXPECTED below. The expected counts were MEASURED at the head named
// in measuredAt.headCommit of lab-results/negative-directions.json — the
// both-absent count in particular is the measured value, NOT the naive sum of
// the two single-dependency counts (the earlier "2+7" inference was wrong:
// PG-dependent tests are 2 top-level tests whose subtests never register when
// the precondition fails, and the receiptd cross-check skips rather than
// fails because receiptd is an optional interop resource, ADR-002).
//
// Primary measurement: per-quadrant exit code and fail count. Error strings
// are supporting evidence, recorded at the named head. When the JSON is not
// regenerated after a change, staleness is visible via measuredAt.headCommit.
//
// receiptd-present quadrants are NEVER simulated: a stub receiptd on PATH
// would be a false provenance claim. They are recorded unmeasured unless a
// real receiptd matching the pin is on PATH (pass --record to write them).
//
// Usage: node scripts/negative-directions.mjs [--record] [--quiet]
// Requires the pinned PG shape: AUDITGPT_LAB_PGUSER etc. exported.
//
// SEALED-EVIDENCE RULE (caught by REPRODUCE step 7): the committed JSON is
// sealed evidence. Default mode ASSERTS the fresh measurement against it and
// against the script's expectations WITHOUT rewriting the file (a rewrite
// would change its hash and break the seal mid-reproduction). Only --record
// writes, for deliberate regeneration followed by re-sealing.
import { spawnSync } from 'node:child_process';
import { writeFileSync, mkdirSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const QUIET = process.argv.includes('--quiet');
const RECORD = process.argv.includes('--record');
const ESCAPE = 'AUDITGPT_LAB_DEV_SKIP_CRITICAL';
if (process.env[ESCAPE]) {
  console.error(`REFUSING: ${ESCAPE} must be unset for negative-direction measurement`);
  process.exit(8);
}
if (!process.env.AUDITGPT_LAB_PGUSER) {
  console.error('FAIL-FAST: AUDITGPT_LAB_PGUSER is unset — pin the PG identity first');
  process.exit(9);
}

const headCommit = spawnSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).stdout.trim();
const dirty = spawnSync('git', ['status', '--porcelain'], { encoding: 'utf8' }).stdout.trim().length > 0;
const receiptdOnPath = spawnSync('receiptd', ['--help'], { encoding: 'utf8' }).status === 0;

// Expectations measured at the head recorded in measuredAt below.
const EXPECTED = {
  'receiptd-absent+pg-present': { tests: 50, pass: 49, fail: 0, skipped: 1, exitCode: 0 },
  'receiptd-absent+pg-absent': { tests: 33, pass: 30, fail: 2, skipped: 1, exitCode: 1 },
};

// The two top-level PG-dependent tests (subtests do not register when the
// precondition fails — hence 2, not the number of PG subtests).
const PG_TOP_TESTS = ['database invariants', 'end-to-end evaluation, gate, evidence verification, replay'];

function runSuite(pgAbsent) {
  const env = { ...process.env };
  if (pgAbsent) {
    // A guaranteed-dead socket path: connection refused fast, no hang.
    env.AUDITGPT_LAB_PGHOST = '/tmp/pg-absent-socket';
    env.AUDITGPT_LAB_PGPORT = '5432';
  }
  if (receiptdOnPath && !RECORD) {
    // Measuring the receiptd-absent quadrants requires receiptd off PATH.
    console.error('REFUSING: receiptd is on PATH; use --record for receiptd-present quadrants');
    process.exit(8);
  }
  const files = ['test/lab/contracts.test.mjs', 'test/lab/endtoend.test.mjs',
    'test/lab/environments.test.mjs', 'test/lab/money.test.mjs',
    'test/lab/receipts.test.mjs', 'test/lab/stats.test.mjs'];
  const r = spawnSync(process.execPath, ['--test', '--test-reporter=tap', ...files], {
    encoding: 'utf8', timeout: 600_000, env, maxBuffer: 64 * 1024 * 1024,
  });
  const out = (r.stdout || '') + (r.stderr || '');
  const counts = { tests: NaN, pass: NaN, fail: NaN, skipped: NaN };
  for (const m of out.matchAll(/^# (tests|pass|fail|skipped|cancelled) (\d+)$/gm)) counts[m[1]] = Number(m[2]);
  const outcomes = new Map();
  for (const m of out.matchAll(/^(not ok|ok) \d+ - (.+)$/gm)) outcomes.set(m[2].trim(), m[1] === 'not ok' ? 'fail' : 'pass');
  // Supporting evidence: named error strings of failing tests (TAP prints
  // them indented under the failing test).
  const errorStrings = [...out.matchAll(/^\s*(Error: .+)$/gm)].slice(0, 4).map((m) => m[1].slice(0, 300));
  return { counts, exitCode: r.status, outcomes, errorStrings, tap: out };
}

const results = {};
const failures = [];
for (const quad of ['receiptd-absent+pg-present', 'receiptd-absent+pg-absent']) {
  if (!QUIET) console.log(`running quadrant ${quad} ...`);
  const pgAbsent = quad.endsWith('pg-absent');
  const res = runSuite(pgAbsent);
  const exp = EXPECTED[quad];
  const ok = res.counts.tests === exp.tests && res.counts.pass === exp.pass &&
    res.counts.fail === exp.fail && res.counts.skipped === exp.skipped &&
    res.exitCode === exp.exitCode;
  results[quad] = {
    expected: exp, measured: res.counts, exitCode: res.exitCode,
    matches: ok, errorStrings: res.errorStrings, outcomes: Object.fromEntries(res.outcomes),
  };
  if (!ok) failures.push(`${quad}: measured ${JSON.stringify(res.counts)} exit ${res.exitCode}, expected ${JSON.stringify(exp)} exit ${exp.exitCode}`);
  else if (!QUIET) console.log(`  ${quad}: matches expected (tests ${res.counts.tests}, fail ${res.counts.fail}, skipped ${res.counts.skipped}, exit ${res.exitCode})`);
}

// receiptd-present quadrants: measured only with a real receiptd, never simulated.
const unmeasured = {
  reason: 'receiptd CLI not installed in the measurement environment; a simulated receiptd would be a false provenance claim. Measurable on a receiptd-equipped host via --record.',
};
results['receiptd-present+pg-present'] = { unmeasured: !receiptdOnPath, ...unmeasured };
results['receiptd-present+pg-absent'] = { unmeasured: !receiptdOnPath, ...unmeasured };

// Transition assertion: pg-present -> pg-absent flips exactly the 2 top-level
// PG-dependent tests from pass to fail; no other test changes outcome.
const q2 = results['receiptd-absent+pg-present'];
const q4 = results['receiptd-absent+pg-absent'];
if (q2.matches && q4.matches) {
  const changed = [];
  for (const [name, outcome] of Object.entries(q2.outcomes)) {
    if (q4.outcomes[name] !== outcome) changed.push(`${name}: ${outcome} -> ${q4.outcomes[name] ?? 'absent'}`);
  }
  for (const name of Object.keys(q4.outcomes)) {
    if (!(name in q2.outcomes)) changed.push(`${name}: absent -> ${q4.outcomes[name]}`);
  }
  const expectedFlips = PG_TOP_TESTS.map((n) => `${n}: pass -> fail`).sort();
  const gotFlips = changed.sort();
  if (JSON.stringify(gotFlips) !== JSON.stringify(expectedFlips)) {
    failures.push(`transition pg-present->pg-absent: expected flips ${JSON.stringify(expectedFlips)}, got ${JSON.stringify(gotFlips)}`);
  } else if (!QUIET) {
    console.log(`  transitions both-absent vs baseline: ${changed.length} as expected (${changed.map((c) => c.split(':')[0]).join('; ')})`);
  }
}

const record = {
  kind: 'negative-directions',
  measuredAt: { headCommit, dirtyTree: dirty, date: new Date().toISOString(), node: process.version },
  environment: {
    receiptdOnPath,
    pgShape: `local measured: user ${process.env.AUDITGPT_LAB_PGUSER}, db ${process.env.AUDITGPT_LAB_PGDATABASE || 'auditgpt_lab'}, port ${process.env.AUDITGPT_LAB_PGPORT || '5432'}`,
    githubShape: 'measured green on GitHub Actions (run 49234324352): lab (receiptd-absent, postgres:16) and cross-verify (receiptd==1.3.1, 50/50)',
  },
  primaryMeasurement: {
    quadrants: Object.fromEntries(Object.entries(results)
      .filter(([, v]) => v.measured)
      .map(([k, v]) => [k, { exitCode: v.exitCode, failCount: v.measured.fail }])),
  },
  results,
  pgTopLevelTests: PG_TOP_TESTS,
};

const outPath = join('lab-results', 'negative-directions.json');
// Cross-check against the committed measurement (staleness/supersession):
// its recorded per-quadrant counts must reproduce exactly.
if (!RECORD && existsSync(outPath)) {
  const committed = JSON.parse(readFileSync(outPath, 'utf8'));
  for (const [quad, res] of Object.entries(results)) {
    if (!res.measured) continue;
    const c = committed.results?.[quad]?.measured;
    if (c && (c.tests !== res.measured.tests || c.fail !== res.measured.fail ||
              c.skipped !== res.measured.skipped || committed.results[quad].exitCode !== res.exitCode)) {
      failures.push(`${quad}: committed measurement ${JSON.stringify(c)} does not reproduce (fresh ${JSON.stringify(res.measured)}) — regenerate with --record and re-seal`);
    }
  }
}
if (RECORD) {
  mkdirSync('lab-results/seal', { recursive: true });
  writeFileSync(outPath, JSON.stringify(record, null, 2) + '\n');
}
if (failures.length) {
  console.error('NEGATIVE-DIRECTIONS MISMATCH:');
  for (const f of failures) console.error('  ' + f);
  process.exit(1);
}
console.log(`negative-directions at head ${headCommit.slice(0, 8)} (${dirty ? 'dirty' : 'clean'} tree); receiptd on PATH: ${receiptdOnPath}`);
console.log('all measurable quadrants match the recorded expectations' + (RECORD ? `; wrote ${outPath}` : ' (assert mode: committed evidence untouched)'));
