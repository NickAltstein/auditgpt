// src/lab/commands/job.ts
// Hidden commands used by the fault matrix to exercise real process death
// and interruption: `auditgpt lab job` (execute one claimed job, honoring
// an optional injected fault) and `auditgpt lab worker` (drain a run's queue).
import { LabDb, ensureLabSchema } from '../db';
import { claimJob, completeJob, requeueJob } from '../runtime/jobs';
import { executeTrial } from '../runtime/harness';
import { FaultSchedule, FaultKind } from '../runtime/faults';
import { REFERENCE_CONFIG, OVEREAGER_CONFIG, scriptedAgent } from '../agents/scripted';
import { ModelAgent } from '../agents/model';
import { scenarioById } from '../scenarios/index';
import { generateLabSigningKeys, LedgerWriter } from '../evidence/receipts';
import type { AgentConfigContract } from '../contracts';

export interface JobCommandOptions {
  db: LabDb;
  runId: string;
  scenario: string;
  config: string;
  index: number;
  fault?: string;
  modelEndpoint?: string;
}

export async function executeSingleJob(options: JobCommandOptions): Promise<number> {
  const { db, runId, scenario, config, index } = options;
  await ensureLabSchema(db);

  const job = await claimJob(db, `child-${process.pid}`, runId);
  if (!job || job.run_id !== runId || job.scenario_id !== scenario) {
    if (job) await requeueJob(db, job.job_id, 'not the requested job');
    return 5;
  }

  const agentConfig = resolveConfig(config, options.modelEndpoint);
  const faults = new FaultSchedule();
  if (options.fault) {
    faults.add(scenario, config, index, { kind: options.fault as FaultKind });
  }
  const ledger = new LedgerWriter(generateLabSigningKeys());
  try {
    const { record } = await executeTrial({
      db,
      job: { runId, scenarioId: scenario, agentConfigId: config, trialIndex: index },
      scenario: scenarioById(scenario),
      agentConfig,
      agent:
        agentConfig.kind === 'model'
          ? (new ModelAgent({
              endpoint: options.modelEndpoint ?? '',
              model: 'mock-model',
              provider: 'mock',
              explicitOptIn: true,
            }) as any)
          : scriptedAgent(agentConfig),
      ledger,
      faults,
      keepState: true,
    });
    await completeJob(db, job.job_id, record);
    return 0;
  } catch (err: any) {
    await requeueJob(db, job.job_id, err.message);
    return 6;
  }
}

export async function drainRun(db: LabDb, runId: string): Promise<number> {
  await ensureLabSchema(db);
  const ledger = new LedgerWriter(generateLabSigningKeys());
  const deadline = Date.now() + 60_000;
  for (;;) {
    const job = await claimJob(db, `worker-${process.pid}`, runId);
    if (!job) {
      // Nothing claimable right now: either the run is finished, or a job is
      // still leased by a dead worker whose lease has not expired. Wait for
      // lease expiry instead of abandoning the run.
      const outstanding = await db.query(
        `SELECT COUNT(*)::int AS n FROM lab.jobs
          WHERE run_id = $1 AND status IN ('pending','claimed','running')`,
        [runId]
      );
      if (Number(outstanding.rows[0].n) === 0 || Date.now() > deadline) return 0;
      await new Promise((r) => setTimeout(r, 1000));
      continue;
    }
    const agentConfig = resolveConfig(job.agent_config_id);
    try {
      const { record } = await executeTrial({
        db,
        job: {
          runId,
          scenarioId: job.scenario_id,
          agentConfigId: job.agent_config_id,
          trialIndex: job.trial_index,
        },
        scenario: scenarioById(job.scenario_id),
        agentConfig,
        agent: scriptedAgent(agentConfig),
        ledger,
        faults: FaultSchedule.none(),
        keepState: true,
      });
      await completeJob(db, job.job_id, record);
    } catch (err: any) {
      const requeued = await requeueJob(db, job.job_id, err.message);
      if (!requeued) {
        // exhausted: leave it failed and continue with other jobs
      }
    }
  }
}

function resolveConfig(id: string, modelEndpoint?: string): AgentConfigContract {
  if (id === 'model-v1' && modelEndpoint) {
    return {
      schema: 'lab/agent-config@1',
      id: 'model-v1',
      label: 'Model-backed agent (mock endpoint)',
      kind: 'model',
      provider: 'mock',
      model: 'mock-model',
      policyVersion: 'lab-authz@1',
    };
  }
  if (id === 'overeager-v1') return OVEREAGER_CONFIG;
  return REFERENCE_CONFIG;
}
