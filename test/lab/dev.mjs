#!/usr/bin/env node
// test/lab/dev.mjs — local development entry point for `npm run test:lab:dev`.
//
// CI never uses this path. It sets AUDITGPT_LAB_DEV_SKIP_CRITICAL=1 for the
// child so PostgreSQL-dependent tests record an explicit skip instead of
// failing when no server is reachable (test/lab/pg-helper.mjs requirePg).
// The skip is visible in the runner output; it is never silent.
import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';

const suiteFiles = readdirSync(import.meta.dirname)
  .filter((f) => f.endsWith('.test.mjs'))
  .sort()
  .map((f) => join(import.meta.dirname, f));

const r = spawnSync(process.execPath, ['--test', ...suiteFiles], {
  stdio: 'inherit',
  env: { ...process.env, AUDITGPT_LAB_DEV_SKIP_CRITICAL: '1' },
});
process.exit(r.status ?? 1);
