// test/lab/pg-helper.mjs — shared PostgreSQL availability check for tests.
//
// Fail-not-skip discipline. Under the strict entry (`npm run test:lab`,
// test/lab/critical.mjs) AUDITGPT_LAB_PGUSER is pinned before any test runs,
// so an unreachable server is a broken environment, not an absent optional
// resource: the test must FAIL, not skip. Only the dev entry
// (`npm run test:lab:dev`, test/lab/dev.mjs) sets
// AUDITGPT_LAB_DEV_SKIP_CRITICAL=1, which downgrades the missing precondition
// to a visible skip. CI never sets the escape.
import { LabDb } from '../../build/lab.lib.js';

export async function pgAvailable() {
  const db = new LabDb();
  try {
    await db.query('SELECT 1');
    return true;
  } catch {
    return false;
  } finally {
    await db.close().catch(() => {});
  }
}

/**
 * Strict precondition gate for PostgreSQL-dependent tests.
 * Returns true when PostgreSQL is reachable. When it is not reachable:
 * strict mode throws (test FAILS with a named message); dev mode records a
 * visible skip and returns false (caller returns early).
 * Usage: `if (!(await requirePg(t))) return;`
 */
export async function requirePg(t) {
  if (await pgAvailable()) return true;
  const msg =
    'FAIL-NOT-SKIP: PostgreSQL was declared (AUDITGPT_LAB_PGUSER pinned by ' +
    'test/lab/critical.mjs) but is not reachable. Fix the server, or run ' +
    'the dev path (npm run test:lab:dev), which sets ' +
    'AUDITGPT_LAB_DEV_SKIP_CRITICAL=1 and records an explicit skip.';
  if (process.env.AUDITGPT_LAB_DEV_SKIP_CRITICAL === '1') {
    t.skip(`DEV-ONLY SKIP (escape set): ${msg}`);
    return false;
  }
  throw new Error(msg);
}

export function uniqueRunId(prefix) {
  return `${prefix}-${Date.now().toString(36)}-${process.pid.toString(36)}`;
}
