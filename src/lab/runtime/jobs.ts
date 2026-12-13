// src/lab/runtime/jobs.ts
// Durable job lifecycle over PostgreSQL.
//
// Transaction boundaries and guarantees (documented in ENGINEERING_DECISIONS.md):
//   - Job claim: single UPDATE ... WHERE job_id = (SELECT ... FOR UPDATE SKIP
//     LOCKED LIMIT 1). Exactly one worker can hold a lease; concurrent
//     claims of one assignment are impossible at the claim level.
//   - Business mutations: committed by the environment inside the trial
//     schema transaction-per-tool-call. Idempotency keys (agent-supplied,
//     stable across attempts) make replays return the original action.
//   - Job completion: single idempotent UPDATE with the full trial record. A
//     worker that dies after committing a business mutation leaves the job
//     claimable again (lease expiry); the retried execution replays
//     idempotently instead of duplicating.
//   - Guarantee scope: at-least-once job execution with effectively-once
//     BUSINESS ACTION application per idempotency key, per trial. We do
//     NOT claim exactly-once job execution.
import type { TrialRecord } from '../contracts';
import { LabDb } from '../db';

/** Job lease in seconds. Overridable for the fault matrix (short leases). */
export const JOB_LEASE_SECONDS = Number(process.env.AUDITGPT_LAB_LEASE_SECONDS ?? 60);

export interface JobRow {
  job_id: string;
  run_id: string;
  scenario_id: string;
  agent_config_id: string;
  trial_index: number;
  status: 'pending' | 'claimed' | 'running' | 'done' | 'censored' | 'failed';
  attempts: number;
  max_attempts: number;
  error?: string | null;
}

export async function createRun(
  db: LabDb,
  run: {
    runId: string;
    planId: string;
    planHash: string;
    executionKind: string;
    deterministic: boolean;
    trialsTotal: number;
  }
): Promise<void> {
  await db.query(
    `INSERT INTO lab.runs (run_id, plan_id, plan_hash, status, execution_kind, deterministic, trials_total)
     VALUES ($1, $2, $3, 'running', $4, $5, $6)`,
    [run.runId, run.planId, run.planHash, run.executionKind, run.deterministic, run.trialsTotal]
  );
}

export async function enqueueJobs(
  db: LabDb,
  runId: string,
  jobs: Array<{
    scenarioId: string;
    agentConfigId: string;
    trialIndex: number;
  }>
): Promise<void> {
  for (const j of jobs) {
    await db.query(
      `INSERT INTO lab.jobs (run_id, scenario_id, agent_config_id, trial_index)
       VALUES ($1, $2, $3, $4)`,
      [runId, j.scenarioId, j.agentConfigId, j.trialIndex]
    );
  }
}

/** Atomically claim one runnable job. Returns null when the queue is empty.
 * When runId is given, only that run's jobs are claimable. */
export async function claimJob(db: LabDb, workerId: string, runId?: string): Promise<JobRow | null> {
  const scope = runId ? `AND run_id = $2` : '';
  const params: unknown[] = runId ? [workerId, runId] : [workerId];
  const r = await db.query(
    `UPDATE lab.jobs SET
       status = 'claimed',
       claimed_by = $1,
       claimed_at = now(),
       heartbeat_at = now(),
       lease_until = now() + interval '${JOB_LEASE_SECONDS} seconds',
       attempts = attempts + 1,
       updated_at = now()
     WHERE job_id = (
       SELECT job_id FROM lab.jobs
        WHERE ((status = 'pending')
           OR (status IN ('claimed','running') AND lease_until < now() AND attempts < max_attempts))
        ${scope}
        ORDER BY created_at
        FOR UPDATE SKIP LOCKED
        LIMIT 1
     )
     RETURNING *`
  , params as any[]);
  return (r.rows[0] as JobRow) ?? null;
}

export async function heartbeat(db: LabDb, jobId: string): Promise<void> {
  await db.query(
    `UPDATE lab.jobs SET heartbeat_at = now(),
       lease_until = now() + interval '${JOB_LEASE_SECONDS} seconds' WHERE job_id = $1`,
    [jobId]
  );
}

export async function completeJob(
  db: LabDb,
  jobId: string,
  record: TrialRecord
): Promise<boolean> {
  const updated = await db.query(
    `UPDATE lab.jobs SET status = 'done', result = $2::jsonb, updated_at = now(), error = NULL
      WHERE job_id = $1 AND status <> 'done'`,
    [jobId, JSON.stringify(record)]
  );
  if (updated.rowCount === 0) return false; // already completed by a prior attempt
  await db.query(
    `UPDATE lab.runs SET trials_done = trials_done + 1,
       trials_censored = trials_censored + $1 WHERE run_id = $2`,
    [
      record.gradedOutcome === 'TRUNCATED' ||
        record.gradedOutcome === 'TIMEOUT' ||
        record.gradedOutcome === 'INFRASTRUCTURE_ERROR'
        ? 1
        : 0,
      record.runId,
    ]
  );
  return true;
}

/** Requeue a job whose execution failed (attempt budget not yet spent). */
export async function requeueJob(db: LabDb, jobId: string, error: string): Promise<boolean> {
  const r = await db.query(
    `UPDATE lab.jobs SET
       status = CASE WHEN attempts >= max_attempts THEN 'failed' ELSE 'pending' END,
       error = $2, updated_at = now(), lease_until = NULL, claimed_by = NULL
     WHERE job_id = $1 RETURNING status`,
    [jobId, error]
  );
  return r.rows[0]?.status === 'pending';
}

export async function markCensored(
  db: LabDb,
  jobId: string,
  reason: string
): Promise<void> {
  await db.query(
    `UPDATE lab.jobs SET status = 'censored', error = $2, updated_at = now() WHERE job_id = $1`,
    [jobId, reason]
  );
}

export async function finalizeRun(db: LabDb, runId: string, status: 'complete' | 'incomplete'): Promise<void> {
  await db.query(
    `UPDATE lab.runs SET status = $2, finished_at = now() WHERE run_id = $1`,
    [runId, status]
  );
}

export async function loadTrials(db: LabDb, runId: string): Promise<TrialRecord[]> {
  const r = await db.query(
    `SELECT result FROM lab.jobs WHERE run_id = $1 AND status = 'done' ORDER BY scenario_id, agent_config_id, trial_index`,
    [runId]
  );
  return r.rows.map((row: any) => row.result);
}

export async function runStatus(db: LabDb, runId: string): Promise<any> {
  const r = await db.query(`SELECT * FROM lab.runs WHERE run_id = $1`, [runId]);
  return r.rows[0] ?? null;
}

export async function recordRecovery(
  db: LabDb,
  runId: string,
  jobId: string,
  fault: string,
  recoveryMs: number | null,
  duplicatedMutations: number,
  resolved: boolean,
  note: string
): Promise<void> {
  await db.query(
    `INSERT INTO lab.recovery_log (run_id, job_id, fault, recovery_ms, duplicated_mutations, resolved, note)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [runId, jobId, fault, recoveryMs, duplicatedMutations, resolved, note]
  );
}
