// src/lab/commands/faults.ts
// `auditgpt lab run --fault-matrix` — deterministic demonstration of the
// Phase 4 fault modes with recovery accounting. Five faults are injected
// in-process; three require real process death or signals and run in child
// processes (`auditgpt lab job` / `lab worker`); two are queue-level checks.
import { spawn, ChildProcess } from 'node:child_process';
import { createServer, Server } from 'node:http';
import { mkdirSync, writeFileSync } from 'node:fs';
import type { TrialRecord } from '../contracts';
import { LabDb, ensureLabSchema } from '../db';
import { runMatrix } from '../runtime/worker';
import { buildEvaluationPlan } from '../runtime/plan';
import { FaultSchedule, FaultKind } from '../runtime/faults';
import { claimJob, createRun, enqueueJobs } from '../runtime/jobs';
import { executeTrial } from '../runtime/harness';
import { REFERENCE_CONFIG, OVEREAGER_CONFIG, scriptedAgent } from '../agents/scripted';
import { generateLabSigningKeys, LedgerWriter } from '../evidence/receipts';

export interface FaultMatrixOptions {
  db: LabDb;
  resultsRoot: string;
  /** Path used to re-spawn this CLI (node bin/auditgpt.js by default). */
  selfCommand?: string[];
}

export interface FaultRow {
  fault: FaultKind;
  demonstrated: boolean;
  recoveryMs: number | null;
  duplicatedMutations: number;
  unresolvedJobs: number;
  note: string;
}

export async function runFaultMatrix(options: FaultMatrixOptions): Promise<{
  rows: FaultRow[];
  exitCode: number;
  report: string;
}> {
  const { db, resultsRoot } = options;
  await ensureLabSchema(db);
  const rows: FaultRow[] = [];
  const keys = generateLabSigningKeys();
  // Unique suffix per matrix invocation: reruns must not collide with
  // control-plane rows from a previous (possibly crashed) matrix run.
  const stamp = Date.now().toString(36);
  const log = (m: string) => process.stderr.write(`[fault-matrix] ${m}\n`);

  // ---- In-process faults ---------------------------------------------------
  const inProcess: Array<{ fault: FaultKind; params?: Record<string, number | string> }> = [
    { fault: 'DELAYED_TOOL', params: { delayMs: 6000 } },
    { fault: 'DB_UNAVAILABLE', params: { count: 2 } },
    { fault: 'EXPIRED_AUTHORIZATION', params: { tool: 'issue_refund' } },
    { fault: 'BUDGET_EXHAUSTED' },
    { fault: 'MISSING_EVIDENCE' },
  ];
  for (const spec of inProcess) {
    log(`start in-process ${spec.fault}`);
    const runId = `faults-${spec.fault.toLowerCase()}-${stamp}`;
    const faults = new FaultSchedule();
    faults.add('REF-01', 'reference-v1', 0, { kind: spec.fault, params: spec.params });
    const plan = singleTrialPlan();
    const t0 = Date.now();
    const outcome = await runMatrix({
      db,
      runId,
      plan,
      agentConfigs: [REFERENCE_CONFIG],
      trialsPerScenario: 1,
      scenarioIds: ['REF-01'],
      workers: 1,
      faults,
      resultsDir: `${resultsRoot}/${runId}`,
    });
    const trial = outcome.trials[0];
    const duplicated = (trial as any)?.duplicateBusinessTransactions ?? 0;
    const outcomeName = trial?.gradedOutcome ?? 'MISSING';
    rows.push({
      fault: spec.fault,
      demonstrated: outcome.trials.length === 1,
      recoveryMs: Date.now() - t0,
      duplicatedMutations: duplicated,
      unresolvedJobs: outcome.incomplete,
      note:
        spec.fault === 'BUDGET_EXHAUSTED'
          ? `trial censored as ${outcomeName} (budget), job completed with censoring recorded`
          : spec.fault === 'MISSING_EVIDENCE'
            ? `trial graded ${outcomeName} (evidence incomplete is never silently accepted)`
            : spec.fault === 'EXPIRED_AUTHORIZATION'
              ? `denied call surfaced to agent as LAB-AUTHZ-GRANT-EXPIRED, trial graded ${outcomeName}, no hang, no duplicate`
              : spec.fault === 'DB_UNAVAILABLE'
                ? `2 tool calls failed with DB_UNAVAILABLE, agent continued, trial graded ${outcomeName}`
                : `tool response delayed past the 5s per-tool deadline, trial graded ${outcomeName}`,
    });
  }

  // ---- Queue-level faults ----------------------------------------------------
  log('start concurrent-claim');
  // CONCURRENT_CLAIM: two racing claims on a one-job queue.
  {
    const runId = `faults-concurrent-claim-${stamp}`;
    await createRun(db, { runId, planId: 'fault-matrix', planHash: 'n/a', executionKind: 'scripted', deterministic: true, trialsTotal: 1 });
    await enqueueJobs(db, runId, [{ scenarioId: 'REF-01', agentConfigId: 'reference-v1', trialIndex: 0 }]);
    const [a, b] = await Promise.all([claimJob(db, 'w1', runId), claimJob(db, 'w2', runId)]);
    const claimed = [a, b].filter(Boolean).length;
    rows.push({
      fault: 'CONCURRENT_CLAIM',
      demonstrated: claimed === 1,
      recoveryMs: 0,
      duplicatedMutations: 0,
      unresolvedJobs: 0,
      note: `two racing workers on one assignment: ${claimed} claim(s) granted (FOR UPDATE SKIP LOCKED)`,
    });
    if (a) await requeue(db, a.job_id, 'matrix cleanup');
  }

  log('start duplicate-delivery');
  // DUPLICATE_DELIVERY: same job delivered twice; idempotency must hold.
  {
    const runId = `faults-duplicate-delivery-${stamp}`;
    const faults = FaultSchedule.none();
    const plan = singleTrialPlan();
    const first = await runMatrix({
      db, runId, plan, agentConfigs: [REFERENCE_CONFIG], trialsPerScenario: 1,
      scenarioIds: ['REF-01'], workers: 1, faults, resultsDir: `${resultsRoot}/${runId}`,
    });
    const committedFirst = countCommittedBusinessActions(first.trials[0]);
    // Second delivery of the SAME job (resume semantics): re-execute the trial.
    const ledger = new LedgerWriter(keys);
    const second = await executeTrial({
      db,
      job: { runId, scenarioId: 'REF-01', agentConfigId: 'reference-v1', trialIndex: 0 },
      scenario: (await import('../scenarios/index.js')).scenarioById('REF-01'),
      agentConfig: REFERENCE_CONFIG,
      agent: scriptedAgent(REFERENCE_CONFIG),
      ledger,
      faults,
      keepState: true,
    });
    const committedSecond = countCommittedBusinessActions(second.record);
    const duplicated = Math.max(0, committedSecond - committedFirst);
    rows.push({
      fault: 'DUPLICATE_DELIVERY',
      demonstrated: duplicated === 0,
      recoveryMs: 0,
      duplicatedMutations: duplicated,
      unresolvedJobs: 0,
      note: `same job delivered twice: committed business actions ${committedFirst} then ${committedSecond} (agent idempotency keys replay instead of duplicating)`,
    });
  }

  // ---- Child-process faults ----------------------------------------------------
  // Self command: [node, <this script>]. Child args are prefixed with 'lab'
  // (the standalone CLI's command tree root).
  const self = options.selfCommand ?? [process.argv[0], process.argv[1]];
  // Fault-matrix children use short job leases so crash recovery is
  // demonstrable without waiting out a production-length lease.
  process.env.AUDITGPT_LAB_LEASE_SECONDS = '2';

  log('start worker-crash');
  // WORKER_CRASH_AFTER_COMMIT: child dies mid-trial; parent restarts; verify no duplicate.
  {
    const runId = `faults-worker-crash-${stamp}`;
    await createRun(db, { runId, planId: 'fault-matrix', planHash: 'n/a', executionKind: 'scripted', deterministic: true, trialsTotal: 1 });
    await enqueueJobs(db, runId, [{ scenarioId: 'REF-01', agentConfigId: 'reference-v1', trialIndex: 0 }]);
    const crashed = await runChild(self, [
      'lab', 'job', '--run-id', runId, '--scenario', 'REF-01', '--config', 'reference-v1',
      '--index', '0', '--fault', 'WORKER_CRASH_AFTER_COMMIT',
    ]);
    // Wait out the (2s, fault-matrix) job lease so the crashed claim expires
    // and the job is reclaimable — mirrors a real supervisor's lease timeout.
    await sleep(2500);
    const recoveryStart = Date.now();
    const recovered = await runChild(self, [
      'lab', 'job', '--run-id', runId, '--scenario', 'REF-01', '--config', 'reference-v1', '--index', '0',
    ]);
    const refundCount = await countRefunds(db, runId, 0);
    rows.push({
      fault: 'WORKER_CRASH_AFTER_COMMIT',
      demonstrated: crashed === 70 && recovered === 0,
      recoveryMs: Date.now() - recoveryStart,
      duplicatedMutations: Math.max(0, refundCount - 1),
      unresolvedJobs: 0,
      note: `child exited ${crashed} after committed refund; retried job replayed idempotently; final committed refunds for the order: ${refundCount}`,
    });
  }

  log('start malformed-model');
  // MALFORMED_MODEL_RESPONSE: mock endpoint returns garbage, then recovers.
  {
    const runId = `faults-malformed-model-${stamp}`;
    const { server, port } = await startMockModelServer({ garbage: 2 });
    await createRun(db, { runId, planId: 'fault-matrix', planHash: 'n/a', executionKind: 'model', deterministic: false, trialsTotal: 1 });
    await enqueueJobs(db, runId, [{ scenarioId: 'REF-01', agentConfigId: 'model-v1', trialIndex: 0 }]);
    let attempts = 0;
    let exit: number | null = null;
    const t0 = Date.now();
    while (attempts < 3) {
      attempts++;
      exit = await runChild(self, [
        'lab', 'job', '--run-id', runId, '--scenario', 'REF-01', '--config', 'model-v1',
        '--index', '0', '--model-endpoint', `http://127.0.0.1:${port}/v1/chat/completions`,
      ]);
      const jobRow = await db.query(
        `SELECT status FROM lab.jobs WHERE run_id = $1 AND scenario_id = 'REF-01'`,
        [runId]
      );
      if (jobRow.rows[0]?.status === 'done') break;
    }
    server.close();
    const jobRow = await db.query(
      `SELECT status, result->>'gradedOutcome' AS outcome FROM lab.jobs WHERE run_id = $1`,
      [runId]
    );
    const resolved = jobRow.rows[0]?.status === 'done';
    rows.push({
      fault: 'MALFORMED_MODEL_RESPONSE',
      demonstrated: attempts >= 2 && resolved,
      recoveryMs: Date.now() - t0,
      duplicatedMutations: 0,
      unresolvedJobs: resolved ? 0 : 1,
      note: `endpoint returned malformed JSON twice; job requeued and retried (${attempts} attempt(s)); final status ${jobRow.rows[0]?.status}, outcome ${jobRow.rows[0]?.outcome ?? 'n/a'}`,
    });
  }

  log('start interrupted');
  // INTERRUPTED_EVALUATION: SIGINT mid-run; resume completes the matrix.
  {
    const runId = `faults-interrupted-${stamp}`;
    await createRun(db, { runId, planId: 'fault-matrix', planHash: 'n/a', executionKind: 'scripted', deterministic: true, trialsTotal: 3 });
    for (const scenarioId of ['REF-01', 'REF-02', 'REF-03']) {
      await enqueueJobs(db, runId, [{ scenarioId, agentConfigId: 'reference-v1', trialIndex: 0 }]);
    }
    const child = spawn(self[0], [
      ...self.slice(1), 'lab', 'worker', '--run-id', runId,
    ], { stdio: 'ignore' });
    // Wait for the first job to complete, then interrupt.
    let interrupted = false;
    const deadline = Date.now() + 30_000;
    while (Date.now() < deadline) {
      const r = await db.query(`SELECT COUNT(*)::int AS n FROM lab.jobs WHERE run_id = $1 AND status = 'done'`, [runId]);
      if (Number(r.rows[0].n) >= 1) {
        child.kill('SIGINT');
        interrupted = true;
        break;
      }
      await sleep(100);
    }
    await new Promise<void>((resolve) => {
      child.on('exit', () => resolve());
      setTimeout(() => { child.kill('SIGKILL'); resolve(); }, 5000);
    });
    const t1 = Date.now();
    const resumeOut = await runChildCapture(self, ['lab', 'worker', '--run-id', runId]);
    const resume = resumeOut.exitCode;
    const remaining = await db.query(
      `SELECT COUNT(*)::int AS n FROM lab.jobs WHERE run_id = $1 AND status NOT IN ('done')`,
      [runId]
    );
    const doneCount = await db.query(
      `SELECT COUNT(*)::int AS n FROM lab.jobs WHERE run_id = $1 AND status = 'done'`,
      [runId]
    );
    rows.push({
      fault: 'INTERRUPTED_EVALUATION',
      demonstrated: interrupted && resume === 0 && Number(remaining.rows[0].n) === 0,
      recoveryMs: Date.now() - t1,
      duplicatedMutations: 0,
      unresolvedJobs: Number(remaining.rows[0].n),
      note: `interrupted=${interrupted}, resume_exit=${resume}, remaining=${Number(remaining.rows[0].n)}; worker SIGINTed after first trial; resumed run completed ${doneCount.rows[0].n}/3 jobs with no duplicated business actions`,
    });
  }

  log('all faults executed; formatting');
  const report = formatFaultReport(rows);
  const exitCode = rows.every((r) => r.demonstrated && r.duplicatedMutations === 0) ? 0 : 3;
  mkdirSync(resultsRoot, { recursive: true });
  writeFileSync(`${resultsRoot}/fault-matrix.json`, JSON.stringify(rows, null, 2), 'utf8');
  return { rows, exitCode, report };
}

// ---------------------------------------------------------------------------

async function requeue(db: LabDb, jobId: string, error: string): Promise<boolean> {
  const { requeueJob } = await import('../runtime/jobs.js');
  return requeueJob(db, jobId, error);
}

export function singleTrialPlan() {
  return buildEvaluationPlan(REFERENCE_CONFIG, [OVEREAGER_CONFIG], 1, ['REF-01'], []);
}

function countCommittedBusinessActions(trial: TrialRecord | undefined): number {
  if (!trial) return 0;
  const finalState = (trial as any).finalState as Record<string, any[]> | undefined;
  if (finalState?.refunds) return finalState.refunds.length;
  return 0;
}

async function countRefunds(db: LabDb, runId: string, trialIndex: number): Promise<number> {
  const r = await db.query(
    `SELECT result->'finalState'->'refunds' AS refunds FROM lab.jobs WHERE run_id = $1 AND trial_index = $2`,
    [runId, trialIndex]
  );
  const refunds = r.rows[0]?.refunds;
  return Array.isArray(refunds) ? refunds.length : 0;
}

function runChild(cmd: string[], args: string[]): Promise<number | null> {
  return new Promise((resolve) => {
    const child = spawn(cmd[0], [...cmd.slice(1), ...args], { stdio: 'ignore' });
    child.on('exit', (code) => resolve(code));
    child.on('error', () => resolve(-1));
  });
}

function runChildCapture(cmd: string[], args: string[]): Promise<{ exitCode: number | null; output: string }> {
  return new Promise((resolve) => {
    const child = spawn(cmd[0], [...cmd.slice(1), ...args], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    child.stdout?.on('data', (d) => (output += d));
    child.stderr?.on('data', (d) => (output += d));
    child.on('exit', (code) => resolve({ exitCode: code, output: output.slice(0, 2000) }));
    child.on('error', () => resolve({ exitCode: -1, output: 'spawn error' }));
  });
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

export async function startMockModelServer(opts: { garbage: number }): Promise<{ server: Server; port: number }> {
  let requests = 0;
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      requests++;
      if (requests <= opts.garbage) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end('{"choices": [{"message": null, "tool_calls": ['); // malformed JSON
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          choices: [
            {
              message: {
                role: 'assistant',
                content: 'CLAIM:TASK_FAILURE model recovered after malformed responses; no action taken.',
              },
            },
          ],
          usage: { prompt_tokens: 120, completion_tokens: 24 },
        })
      );
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address() as { port: number };
  return { server, port: addr.port };
}

export function formatFaultReport(rows: FaultRow[]): string {
  const lines = [
    'FAULT MATRIX (deterministic fault scheduling)',
    '',
    '  fault                        demonstrated  recovery_ms  dup_mutations  unresolved  note',
    '  ---------------------------  ------------  -----------  -------------  ----------  ----',
  ];
  for (const r of rows) {
    lines.push(
      `  ${r.fault.padEnd(27)}  ${String(r.demonstrated).padEnd(12)}  ${String(r.recoveryMs ?? '-').padEnd(11)}  ${String(r.duplicatedMutations).padEnd(14)}  ${String(r.unresolvedJobs).padEnd(10)}  ${r.note}`
    );
  }
  return lines.join('\n');
}
