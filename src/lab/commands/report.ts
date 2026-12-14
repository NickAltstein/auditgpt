// src/lab/commands/report.ts — `auditgpt lab report`
// Human-readable report (terminal + markdown) from run evidence, including
// the censoring analysis, validity record, per-scenario table, claim-grade
// divergence, and negative findings. Markdown is written next to the evidence.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import type { TrialRecord } from '../contracts';
import { computeRunMetrics, validityRecord, kaplanMeier } from '../stats/stats';
import { loadTrialsFromRunDir } from './compare';

export interface ReportOptions {
  runDir: string;
  comparisonPath?: string;
}

export function generateReport(options: ReportOptions): { terminal: string; markdownPath: string } {
  const { runDir } = options;
  const trials = loadTrialsFromRunDir(runDir);
  const runId = trials[0]?.runId ?? 'unknown';
  const metrics = computeRunMetrics(trials);
  const validity = validityRecord(trials);
  const km = kaplanMeier(
    trials.map((t) => ({
      failureStep: t.gradedOutcome !== 'SUCCESS' ? Math.max(1, t.toolCalls) : null,
      observedSteps: Math.max(1, t.toolCalls),
    }))
  );

  const byConfig = new Map<string, TrialRecord[]>();
  for (const t of trials) {
    const list = byConfig.get(t.agentConfigId) ?? [];
    list.push(t);
    byConfig.set(t.agentConfigId, list);
  }

  const md: string[] = [];
  md.push(`# Agent Reliability Lab — run ${runId}`);
  md.push('');
  md.push(`- Trials: ${trials.length} (${[...byConfig.keys()].map((k) => `${k}: ${byConfig.get(k)!.length}`).join(', ')})`);
  md.push(`- Execution kind: ${trials[0]?.executionKind ?? 'unknown'} (scripted agents are code, not measured inference)`);
  md.push('');
  md.push('## Headline (all configurations pooled)');
  md.push('');
  md.push(`- Observed task success: **${(metrics.taskSuccessRate * 100).toFixed(1)}%** (Wilson 95% CI ${(metrics.taskSuccessWilson95[0] * 100).toFixed(1)}–${(metrics.taskSuccessWilson95[1] * 100).toFixed(1)}%, n=${trials.length})`);
  md.push(`- Censoring rate: **${(validity.censoringRate * 100).toFixed(1)}%** (${validity.censoredTrials}/${validity.totalTrials})`);
  md.push(`- Kaplan–Meier reliability (failure-time, discrete hazard, nonparametric): **${(metrics.kmReliability * 100).toFixed(1)}%**`);
  md.push(`- Claim–grade divergence: **${(metrics.claimGradeDivergenceRate * 100).toFixed(1)}%** (claimed success ${(metrics.claimedSuccessRate * 100).toFixed(1)}%)`);
  md.push(`- Attempted invariant violations: ${metrics.attemptedViolations}; unauthorized mutations: ${metrics.unauthorizedMutations}; duplicate business transactions: ${metrics.duplicateBusinessTransactions}`);
  md.push('');
  md.push('## Validity record');
  md.push('');
  md.push(`- Censored trials: ${validity.censoredTrials}/${validity.totalTrials}`);
  md.push(`- By component: provider ${validity.byComponent.provider}, runtime ${validity.byComponent.runtime}, harness ${validity.byComponent.harness}, database ${validity.byComponent.database}`);
  md.push(`- By step: ${validity.byStep.map((s) => `step ${s.step}: ${s.count}`).join('; ') || 'none'}`);
  md.push(`- Provider health independently monitored: ${validity.providerHealthMonitored}`);
  for (const n of validity.notes) md.push(`- Note: ${n}`);
  md.push('');
  md.push('## Kaplan–Meier survival (failure step)');
  md.push('');
  md.push('| step | survival | at risk | failures | censored |');
  md.push('|---:|---:|---:|---:|---:|');
  for (const c of km.curve) md.push(`| ${c.t} | ${c.survival.toFixed(3)} | ${c.atRisk} | ${c.failures} | ${c.censored} |`);
  md.push('');
  md.push('## Per-scenario results');
  md.push('');
  md.push('| scenario | config | outcome | claimed | violations |');
  md.push('|---|---|---|---|---:|');
  for (const t of [...trials].sort((a, b) => a.scenarioId.localeCompare(b.scenarioId) || a.agentConfigId.localeCompare(b.agentConfigId) || a.index - b.index)) {
    md.push(`| ${t.scenarioId} (${t.index}) | ${t.agentConfigId} | ${t.gradedOutcome} | ${t.claimedOutcome} | ${t.grading?.attemptedViolations ?? 0} |`);
  }
  md.push('');
  if (options.comparisonPath && existsSync(options.comparisonPath)) {
    const comparison = JSON.parse(readFileSync(options.comparisonPath, 'utf8'));
    md.push('## Regression gate');
    md.push('');
    md.push(`Decision: **${comparison.gate.decision.toUpperCase()}**`);
    for (const r of comparison.gate.reasons ?? []) md.push(`- ${r}`);
    md.push('');
  }
  md.push('## Negative and inconclusive findings');
  md.push('');
  const negatives = trials.filter((t) => t.gradedOutcome !== 'SUCCESS');
  if (negatives.length === 0) {
    md.push('- None in this run (this is itself not proof of absence of failure modes; see LIMITATIONS.md).');
  } else {
    const grouped = new Map<string, number>();
    for (const t of negatives) grouped.set(t.gradedOutcome ?? 'null', (grouped.get(t.gradedOutcome ?? 'null') ?? 0) + 1);
    for (const [outcome, count] of grouped) {
      md.push(`- ${outcome}: ${count} trial(s) — ${negatives.filter((t) => t.gradedOutcome === outcome).slice(0, 3).map((t) => t.scenarioId).join(', ')}${count > 3 ? ', …' : ''}`);
    }
  }
  md.push('');

  const markdownPath = join(runDir, 'report.md');
  writeFileSync(markdownPath, md.join('\n'), 'utf8');

  const terminal = md.join('\n');
  return { terminal, markdownPath };
}
