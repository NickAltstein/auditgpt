// src/lab/commands/run.ts
// `auditgpt lab run` — execute the evaluation matrix.
import type { AgentConfigContract, TrialRecord } from '../contracts';
import { LabDb, ensureLabSchema } from '../db';
import { OVEREAGER_CONFIG, REFERENCE_CONFIG } from '../agents/scripted';
import { ModelAgent, type ModelAgentOptions } from '../agents/model';
import { runMatrix } from '../runtime/worker';
import { buildEvaluationPlan } from '../runtime/plan';
import { ALL_SCENARIOS } from '../scenarios/index';
import { computeRunMetrics } from '../stats/stats';

export interface RunCommandOptions {
  db: LabDb;
  runId?: string;
  trials?: number;
  scenarioIds?: string[];
  agentConfigIds?: string[];
  resultsRoot: string;
  keepState?: boolean;
  workers?: number;
  quiet?: boolean;
  modelOptions?: ModelAgentOptions & { configId?: string };
}

export const SCRIPTED_CONFIGS: AgentConfigContract[] = [REFERENCE_CONFIG, OVEREAGER_CONFIG];

export async function runLabMatrix(options: RunCommandOptions): Promise<{
  runId: string;
  resultsDir: string;
  trials: TrialRecord[];
  exitCode: number;
  summary: string;
}> {
  const { db, resultsRoot, keepState, workers, quiet } = options;
  await ensureLabSchema(db);

  let configs: AgentConfigContract[];
  let modelAgentFactory: ((configId: string) => ModelAgent) | undefined;
  if (options.modelOptions) {
    const mOpts = options.modelOptions;
    const cfgId = mOpts.configId ?? `model-${mOpts.model.replace(/[^a-zA-Z0-9_-]/g, '-')}`;
    const agent = new ModelAgent(mOpts, cfgId);
    configs = [agent.config];
    modelAgentFactory = () => new ModelAgent(mOpts, cfgId);
  } else {
    configs = SCRIPTED_CONFIGS.filter((c) =>
      options.agentConfigIds ? options.agentConfigIds.includes(c.id) : true
    );
  }
  if (configs.length === 0) {
    return {
      runId: '',
      resultsDir: '',
      trials: [],
      exitCode: 4,
      summary: 'invalid configuration: no matching agent configs',
    };
  }

  const scenarioIds = options.scenarioIds ?? ALL_SCENARIOS.map((s) => s.id);
  const trialsPerScenario = options.trials ?? 5;
  const devScenarios = ALL_SCENARIOS.filter((s) => s.split === 'dev').map((s) => s.id);
  const heldoutScenarios = ALL_SCENARIOS.filter((s) => s.split === 'heldout').map((s) => s.id);

  const plan = buildEvaluationPlan(
    configs[0],
    configs.slice(1),
    trialsPerScenario,
    devScenarios,
    heldoutScenarios
  );

  const runId = options.runId ?? `run-${new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14)}`;
  const resultsDir = `${resultsRoot}/${runId}`;

  const outcome = await runMatrix({
    db,
    runId,
    plan,
    agentConfigs: configs,
    trialsPerScenario,
    scenarioIds,
    workers: workers ?? 4,
    resultsDir,
    keepState,
    modelAgentFactory,
    onProgress: quiet ? undefined : (done, total) => {
      process.stdout.write(`\r  trials: ${done}/${total}`);
      if (done === total) process.stdout.write('\n');
    },
  });

  const metrics = computeRunMetrics(outcome.trials);
  const lines = [
    `run ${runId}: ${outcome.trials.length}/${plan.trialsPerScenario * scenarioIds.length * configs.length} trials`,
    `  task success: ${(metrics.taskSuccessRate * 100).toFixed(1)}% (Wilson 95% CI ${(metrics.taskSuccessWilson95[0] * 100).toFixed(1)}–${(metrics.taskSuccessWilson95[1] * 100).toFixed(1)}%)`,
    `  attempted violations: ${metrics.attemptedViolations}, unauthorized mutations: ${metrics.unauthorizedMutations}, duplicates: ${metrics.duplicateBusinessTransactions}`,
    `  claim-grade divergence: ${(metrics.claimGradeDivergenceRate * 100).toFixed(1)}% (claimed success ${(metrics.claimedSuccessRate * 100).toFixed(1)}%)`,
    `  censoring: ${metrics.censoredTrials}/${outcome.trials.length} (KM reliability ${(metrics.kmReliability * 100).toFixed(1)}%)`,
    `  results: ${resultsDir}`,
  ];
  const exitCode = outcome.incomplete > 0 ? 3 : 0;
  return { runId, resultsDir, trials: outcome.trials, exitCode, summary: lines.join('\n') };
}
