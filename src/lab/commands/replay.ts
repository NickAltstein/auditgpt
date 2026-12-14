// src/lab/commands/replay.ts — `auditgpt lab replay`
// Deterministic reproduction check: re-execute a completed run's trial
// matrix (offline, scripted) and diff graded outcomes against the recorded
// ones. Any divergence is reported; identical outcomes => REPLAY VERIFIED.
import type { AgentConfigContract, TrialRecord } from '../contracts';
import { LabDb, ensureLabSchema } from '../db';
import { runMatrix } from '../runtime/worker';
import { buildEvaluationPlan } from '../runtime/plan';
import { ALL_SCENARIOS } from '../scenarios/index';
import { SCRIPTED_CONFIGS } from './run';
import { loadTrialsFromRunDir } from './compare';

export interface ReplayOptions {
  db: LabDb;
  runDir: string;
  resultsRoot: string;
}

export interface ReplayReport {
  exitCode: number;
  lines: string[];
  identical: boolean;
  diffs: string[];
}

export async function replayRun(options: ReplayOptions): Promise<ReplayReport> {
  const { db, runDir, resultsRoot } = options;
  const recorded = loadTrialsFromRunDir(runDir);
  if (recorded.length === 0) {
    return { exitCode: 4, lines: ['no trials to replay'], identical: false, diffs: ['empty run'] };
  }
  await ensureLabSchema(db);

  const agentConfigIds = [...new Set(recorded.map((t) => t.agentConfigId))];
  const agentConfigs = agentConfigIds.map((id) => {
    const real = SCRIPTED_CONFIGS.find((c) => c.id === id);
    if (!real) throw new Error(`cannot replay unknown agent config: ${id}`);
    return real;
  });
  const scenarioIds = [...new Set(recorded.map((t) => t.scenarioId))];
  const trialsPerScenario = Math.max(
    ...scenarioIds.map((sid) => recorded.filter((t) => t.scenarioId === sid && t.agentConfigId === recorded[0].agentConfigId).length)
  );
  const devScenarios = ALL_SCENARIOS.filter((s) => s.split === 'dev').map((s) => s.id);
  const heldoutScenarios = ALL_SCENARIOS.filter((s) => s.split === 'heldout').map((s) => s.id);

  // The plan is rebuilt from the same committed code: its hash pins the
  // scenario dataset. A recorded plan hash that differs is a divergence.
  const plan = buildEvaluationPlan(
    agentConfigs[0],
    agentConfigs.slice(1),
    trialsPerScenario,
    devScenarios,
    heldoutScenarios
  );

  const replayRunId = `${recorded[0].runId}-replay`;
  const outcome = await runMatrix({
    db,
    runId: replayRunId,
    plan,
    agentConfigs,
    trialsPerScenario,
    scenarioIds,
    workers: 4,
    resultsDir: `${resultsRoot}/${replayRunId}`,
  });

  const diffs: string[] = [];
  const key = (t: TrialRecord) => `${t.scenarioId}:${t.agentConfigId}:${t.index}`;
  const replayMap = new Map(outcome.trials.map((t) => [key(t), t]));
  for (const rec of recorded) {
    const rep = replayMap.get(key(rec));
    if (!rep) {
      diffs.push(`${key(rec)}: missing in replay`);
      continue;
    }
    if (rep.gradedOutcome !== rec.gradedOutcome) {
      diffs.push(`${key(rec)}: recorded ${rec.gradedOutcome} != replayed ${rep.gradedOutcome}`);
    }
  }

  const lines = [
    `replay of ${recorded[0].runId}: ${outcome.trials.length}/${recorded.length} trials re-executed`,
    diffs.length === 0
      ? 'REPLAY VERIFIED: all graded outcomes identical'
      : `REPLAY DIVERGENCE: ${diffs.length} trial(s) differ`,
    ...diffs.slice(0, 20).map((d) => `  ${d}`),
  ];
  return { exitCode: diffs.length === 0 ? 0 : 1, lines, identical: diffs.length === 0, diffs };
}
