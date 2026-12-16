// src/lab/runtime/worker.ts
// Worker loop and run orchestration: enqueue the trial matrix, process jobs
// durably, collect trial records, and emit the evidence bundle.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type {
  AgentConfigContract,
  EvidenceManifestRecord,
  TrialRecord,
} from '../contracts';
import { contractHash, sha256Hex } from '../contracts';
import { LabDb } from '../db';
import { ALL_SCENARIOS, scenarioById } from '../scenarios/index';
import { scriptedAgent } from '../agents/scripted';
import type { LabAgent } from '../agents/types';
import { LedgerWriter, generateLabSigningKeys, LabSigningKeys } from '../evidence/receipts';
import { EvaluationPlanContract } from './plan';
import {
  claimJob,
  completeJob,
  createRun,
  enqueueJobs,
  finalizeRun,
  loadTrials,
  requeueJob,
} from './jobs';
import { executeTrial } from './harness';
import { FaultSchedule } from './faults';

export interface RunOptions {
  db: LabDb;
  runId: string;
  plan: EvaluationPlanContract;
  agentConfigs: AgentConfigContract[];
  trialsPerScenario?: number;
  scenarioIds?: string[];
  workers?: number;
  faults?: FaultSchedule;
  resultsDir: string;
  keepState?: boolean;
  modelAgentFactory?: (configId: string) => LabAgent;
  onProgress?: (done: number, total: number) => void;
}

export interface RunOutcome {
  runId: string;
  trials: TrialRecord[];
  resultsDir: string;
  receiptsPath: string;
  manifestPath: string;
  keys: LabSigningKeys;
  ledger: LedgerWriter;
  incomplete: number;
}

export async function runMatrix(options: RunOptions): Promise<RunOutcome> {
  const {
    db,
    runId,
    plan,
    agentConfigs,
    trialsPerScenario = plan.trialsPerScenario,
    scenarioIds = ALL_SCENARIOS.map((s) => s.id),
    workers = 4,
    faults = FaultSchedule.none(),
    resultsDir,
    keepState,
    modelAgentFactory,
    onProgress,
  } = options;

  const scenarios = scenarioIds.map((id) => scenarioById(id));
  const keys = generateLabSigningKeys();
  const ledger = new LedgerWriter(keys);

  const jobs = scenarios.flatMap((s) =>
    agentConfigs.flatMap((c) =>
      Array.from({ length: trialsPerScenario }, (_, i) => ({
        scenarioId: s.id,
        agentConfigId: c.id,
        trialIndex: i,
      }))
    )
  );

  await createRun(db, {
    runId,
    planId: plan.planId,
    planHash: contractHash(plan),
    executionKind: agentConfigs.every((c) => c.kind === 'scripted') ? 'scripted' : 'model',
    deterministic: agentConfigs.every((c) => c.kind === 'scripted'),
    trialsTotal: jobs.length,
  });
  await enqueueJobs(db, runId, jobs);

  let done = 0;
  const total = jobs.length;
  const stopAll = { stopped: false };

  async function workerLoop(workerId: string): Promise<void> {
    while (!stopAll.stopped) {
      const job = await claimJob(db, workerId);
      if (!job) {
        // Queue drained (or everything leased/failed).
        const remaining = await db.query(
          `SELECT COUNT(*)::int AS n FROM lab.jobs WHERE run_id = $1 AND status IN ('pending','claimed','running')`,
          [runId]
        );
        if (Number(remaining.rows[0].n) === 0) return;
        await new Promise((r) => setTimeout(r, 50));
        continue;
      }
      const agentConfig = agentConfigs.find((c) => c.id === job.agent_config_id);
      const scenario = scenarios.find((s) => s.id === job.scenario_id);
      if (!agentConfig || !scenario) {
        await requeueJob(db, job.job_id, 'unknown scenario or agent config');
        continue;
      }
      try {
        const agent =
          agentConfig.kind === 'model' && modelAgentFactory
            ? modelAgentFactory(agentConfig.id)
            : scriptedAgent(agentConfig);
        const { record } = await executeTrial({
          db,
          job: {
            runId,
            scenarioId: job.scenario_id,
            agentConfigId: job.agent_config_id,
            trialIndex: job.trial_index,
          },
          scenario,
          agentConfig,
          agent,
          ledger,
          faults,
          keepState,
        });
        const fresh = await completeJob(db, job.job_id, record);
        if (fresh) {
          done++;
          onProgress?.(done, total);
        }
      } catch (err: any) {
        const requeued = await requeueJob(db, job.job_id, err.message);
        if (!requeued) {
          done++;
          onProgress?.(done, total);
        }
      }
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(workers, jobs.length) }, (_, i) =>
      workerLoop(`worker-${i}`)
    )
  );

  const unresolved = await db.query(
    `SELECT COUNT(*)::int AS n FROM lab.jobs WHERE run_id = $1 AND status IN ('failed','censored')`,
    [runId]
  );
  const incomplete = Number(unresolved.rows[0].n);
  await finalizeRun(db, runId, incomplete > 0 ? 'incomplete' : 'complete');

  // ---- Evidence bundle ---------------------------------------------------
  mkdirSync(resultsDir, { recursive: true });
  const trials = await loadTrials(db, runId);
  if (ledger.receipts > 0) ledger.appendCheckpoint();
  const receiptsPath = join(resultsDir, 'receipts.jsonl');
  writeFileSync(receiptsPath, ledger.serialize(), 'utf8');
  const trialsPath = join(resultsDir, 'trials.jsonl');
  writeFileSync(
    trialsPath,
    trials.map((t) => JSON.stringify(t)).join('\n') + (trials.length ? '\n' : ''),
    'utf8'
  );
  const manifestPath = join(resultsDir, 'manifest.json');
  const manifest: EvidenceManifestRecord = {
    schema: 'lab/evidence-manifest@1',
    runId,
    createdAt: new Date().toISOString(),
    planHash: contractHash(plan),
    agentConfigHashes: Object.fromEntries(agentConfigs.map((c) => [c.id, contractHash(c)])),
    scenarioHashes: Object.fromEntries(scenarios.map((s) => [s.id, contractHash(s)])),
    gradingVersion: scenarios[0]?.gradingVersion ?? '',
    authorizationPolicySha256: await authorizationPolicySha(),
    receiptsPublicKeyPem: keys.publicKeyPem,
    receiptsCount: ledger.receipts,
    checkpointsCount: ledger.checkpointCount,
    files: [
      fileEntry(receiptsPath, 'receipt-ledger (receiptd receipt-v1)'),
      fileEntry(trialsPath, 'trial records (graded outcomes + final state)'),
    ],
  };
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');

  return { runId, trials, resultsDir, receiptsPath, manifestPath, keys, ledger, incomplete };
}

function fileEntry(path: string, role: string): { path: string; sha256: string; bytes: number; role: string } {
  const content = readFileSync(path);
  return { path, sha256: sha256Hex(content), bytes: content.length, role };
}

async function authorizationPolicySha(): Promise<string> {
  const { POLICY_SHA256 } = await import('../authorization.js');
  return POLICY_SHA256;
}
