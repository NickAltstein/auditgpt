// test/lab/pg-helper.mjs — shared PostgreSQL availability check for tests.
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

export function uniqueRunId(prefix) {
  return `${prefix}-${Date.now().toString(36)}-${process.pid.toString(36)}`;
}
