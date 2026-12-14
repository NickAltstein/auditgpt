#!/usr/bin/env node
// test/lab/critical.mjs — strict entry point for `npm run test:lab`.
//
// Preflight, BEFORE any test runs:
//   1. The dev escape hatch AUDITGPT_LAB_DEV_SKIP_CRITICAL must be unset.
//      test:lab is the strict path (CI uses it too); a set escape means the
//      caller asked for the dev path and is refused here. Exit code 8.
//   2. AUDITGPT_LAB_PGUSER must be pinned. The lab's PostgreSQL-dependent
//      tests fail-not-skip under this entry (test/lab/pg-helper.mjs
//      requirePg), so the connection identity must be declared up front.
//      Exit code 9 with a named message.
// Only then is the suite spawned. CI asserts both conditions again as
// workflow steps before the first test; REPRODUCE.sh rehearses the
// unset-PGUSER refusal end to end.
import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';

const ESCAPE = 'AUDITGPT_LAB_DEV_SKIP_CRITICAL';

if (process.env[ESCAPE] !== undefined && process.env[ESCAPE] !== '') {
  console.error(
    `REFUSED (exit 8): ${ESCAPE} is set. npm run test:lab is the strict ` +
    'entry; it never runs with the dev escape hatch. Use ' +
    'npm run test:lab:dev locally, and unset AUDITGPT_LAB_DEV_SKIP_CRITICAL ' +
    'before running test:lab.'
  );
  process.exit(8);
}

if (!process.env.AUDITGPT_LAB_PGUSER) {
  console.error(
    'FAIL-FAST (exit 9): AUDITGPT_LAB_PGUSER is unset. The strict suite ' +
    'pins the PostgreSQL identity before any test runs (same pattern as ' +
    'this preflight). Set AUDITGPT_LAB_PGHOST/AUDITGPT_LAB_PGPORT/' +
    'AUDITGPT_LAB_PGDATABASE/AUDITGPT_LAB_PGUSER — see REPRODUCIBILITY.md.'
  );
  process.exit(9);
}

const suiteFiles = readdirSync(new URL('.', import.meta.url))
  .filter((f) => f.endsWith('.test.mjs'))
  .sort()
  .map((f) => join(import.meta.dirname, f));

const r = spawnSync(process.execPath, ['--test', ...suiteFiles], {
  stdio: 'inherit',
  env: process.env,
});
process.exit(r.status ?? 1);
