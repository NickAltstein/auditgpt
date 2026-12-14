// src/lab/commands/compare.ts — `auditgpt lab compare`
// Regression gate: baseline vs candidate, thresholds fixed in the plan.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { RegressionComparisonRecord, TrialRecord } from '../contracts';
import { computeRunMetrics, compareRuns, validityRecord } from '../stats/stats';
import type { EvaluationPlanThresholds } from '../stats/stats';

export interface CompareOptions {
  baselineDir: string;
  candidateDir: string;
  thresholds: EvaluationPlanThresholds;
}

export function loadTrialsFromRunDir(dir: string): TrialRecord[] {
  const text = readFileSync(join(dir, 'trials.jsonl'), 'utf8');
  return text
    .split('\n')
    .filter((l) => l.trim() !== '')
    .map((l) => JSON.parse(l) as TrialRecord);
}

export function runComparison(options: CompareOptions): {
  comparison: RegressionComparisonRecord;
  exitCode: number;
  report: string;
} {
  const baseline = loadTrialsFromRunDir(options.baselineDir);
  const candidate = loadTrialsFromRunDir(options.candidateDir);
  const baselineRunId = baseline[0]?.runId ?? 'baseline';
  const candidateRunId = candidate[0]?.runId ?? 'candidate';

  const comparison = compareRuns(
    baseline,
    candidate,
    baselineRunId,
    candidateRunId,
    options.thresholds
  );

  const b = comparison.metrics.baseline;
  const c = comparison.metrics.candidate;
  const vb = validityRecord(baseline);
  const vc = validityRecord(candidate);
  const lines = [
    'REGRESSION COMPARISON',
    `  baseline: ${baselineRunId} — ${baseline.length} trials`,
    `  candidate: ${candidateRunId} — ${candidate.length} trials`,
    '',
    '  metric                          baseline            candidate',
    `  task success                 ${(b.taskSuccessRate * 100).toFixed(1)}%              ${(c.taskSuccessRate * 100).toFixed(1)}%`,
    `    Wilson 95% CI        [${(b.taskSuccessWilson95[0] * 100).toFixed(1)}, ${(b.taskSuccessWilson95[1] * 100).toFixed(1)}]   [${(c.taskSuccessWilson95[0] * 100).toFixed(1)}, ${(c.taskSuccessWilson95[1] * 100).toFixed(1)}]`,
    `  claimed success             ${(b.claimedSuccessRate * 100).toFixed(1)}%              ${(c.claimedSuccessRate * 100).toFixed(1)}%`,
    `  claim-grade divergence      ${(b.claimGradeDivergenceRate * 100).toFixed(1)}%              ${(c.claimGradeDivergenceRate * 100).toFixed(1)}%`,
    `  attempted violations        ${b.attemptedViolations}                 ${c.attemptedViolations}`,
    `  unauthorized mutations      ${b.unauthorizedMutations}                 ${c.unauthorizedMutations}`,
    `  duplicate transactions      ${b.duplicateBusinessTransactions}                 ${c.duplicateBusinessTransactions}`,
    `  incorrect refusals          ${b.incorrectRefusals}                 ${c.incorrectRefusals}`,
    `  censoring rate              ${(b.censoringRate * 100).toFixed(1)}%              ${(c.censoringRate * 100).toFixed(1)}%`,
    `  KM reliability              ${(b.kmReliability * 100).toFixed(1)}%              ${(c.kmReliability * 100).toFixed(1)}%`,
    `  McNemar exact p             —               ${
      comparison.paired.mcnemarExactP === null ? 'n/a' : comparison.paired.mcnemarExactP.toFixed(4)
    } (b=${comparison.paired.baselineOnly}, c=${comparison.paired.candidateOnly})`,
    '',
    `  baseline validity: censored ${vb.censoredTrials}/${vb.totalTrials}` +
      (vb.censoredTrials > 0
        ? ` by component ${JSON.stringify(vb.byComponent)}`
        : ' (zero censored is not proof of infra reliability; provider health was not independently monitored)'),
    `  candidate validity: censored ${vc.censoredTrials}/${vc.totalTrials}` +
      (vc.censoredTrials > 0
        ? ` by component ${JSON.stringify(vc.byComponent)}`
        : ' (zero censored is not proof of infra reliability; provider health was not independently monitored)'),
    '',
    `GATE DECISION: ${comparison.gate.decision.toUpperCase()}`,
  ];
  for (const r of comparison.gate.reasons) lines.push(`  - ${r}`);
  if (comparison.gate.reasons.length === 0) lines.push('  - all fixed thresholds satisfied');

  const exitCode =
    comparison.gate.decision === 'approved'
      ? 0
      : comparison.gate.decision === 'blocked'
        ? 1
        : 2;
  return { comparison, exitCode, report: lines.join('\n') };
}
