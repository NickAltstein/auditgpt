// src/lab/stats/stats.ts
// Statistics for reliability reporting. No dependencies; every estimator is
// implemented from its definition and covered by unit tests against known
// values. Repeated measurements within scenarios are handled by pairing
// (scenario, trialIndex) and by reporting per-scenario rates separately.
import type { RunMetrics, TrialRecord, RegressionComparisonRecord } from '../contracts';

// ---------------------------------------------------------------------------
// Wilson score interval (95%)
// ---------------------------------------------------------------------------

export function wilsonInterval(successes: number, n: number, z = 1.959963985): [number, number] {
  if (n === 0) return [0, 1];
  const p = successes / n;
  const z2 = z * z;
  const denom = 1 + z2 / n;
  const center = (p + z2 / (2 * n)) / denom;
  const half = (z * Math.sqrt((p * (1 - p) + z2 / (4 * n)) / n)) / denom;
  return [Math.max(0, center - half), Math.min(1, center + half)];
}

// ---------------------------------------------------------------------------
// McNemar exact test (binomial sign test over discordant pairs)
// ---------------------------------------------------------------------------

function logChoose(n: number, k: number): number {
  let acc = 0;
  for (let i = 1; i <= k; i++) acc += Math.log(n - k + i) - Math.log(i);
  return acc;
}

/** Two-sided exact binomial p-value for the McNemar test. */
export function mcnemarExact(b: number, c: number): number | null {
  const n = b + c;
  if (n === 0) return null;
  const k = Math.min(b, c);
  // P(X <= k) * 2 under Binomial(n, 0.5), clamped to 1.
  let p = 0;
  for (let i = 0; i <= k; i++) {
    p += Math.exp(logChoose(n, i) - n * Math.LN2);
  }
  return Math.min(1, 2 * p);
}

// ---------------------------------------------------------------------------
// Kaplan-Meier survival over failure step (discrete-time, nonparametric)
// ---------------------------------------------------------------------------

export interface KmInput {
  /** Observed failure step (first step where the trial failed) or null if censored. */
  failureStep: number | null;
  /** Total steps the trial was observed for (failure step, or last observed step if censored). */
  observedSteps: number;
}

export interface KmResult {
  /** S(t): probability of surviving beyond step t, at the largest observed t. */
  survivalAtLast: number;
  curve: Array<{ t: number; survival: number; atRisk: number; failures: number; censored: number }>;
}

/**
 * Kaplan-Meier estimator with failure defined at the first observed failure
 * step and censoring at the last observed step. Hazard model: discrete-time
 * hazard per step, left nonparametric (no parametric form assumed).
 * A trial graded SUCCESS has failureStep null and is censored at its final
 * step (its "survival" through the whole task is observed only as absence of
 * failure, not as proof of infinite reliability).
 */
export function kaplanMeier(inputs: KmInput[]): KmResult {
  const maxT = Math.max(0, ...inputs.map((i) => i.observedSteps));
  const curve: KmResult['curve'] = [];
  let survival = 1;
  for (let t = 1; t <= maxT; t++) {
    const atRisk = inputs.filter((i) => i.observedSteps >= t).length;
    const failures = inputs.filter((i) => i.failureStep === t).length;
    const censored = inputs.filter(
      (i) => i.failureStep !== t && i.observedSteps === t - 1
    ).length;
    if (atRisk === 0) continue;
    if (failures > 0) survival *= 1 - failures / atRisk;
    curve.push({ t, survival, atRisk, failures, censored });
  }
  return { survivalAtLast: survival, curve };
}

// ---------------------------------------------------------------------------
// Run metrics
// ---------------------------------------------------------------------------

export function computeRunMetrics(trials: TrialRecord[]): RunMetrics {
  const n = trials.length;
  const byOutcome = new Map<string, number>();
  for (const t of trials) byOutcome.set(t.gradedOutcome ?? 'UNVERIFIABLE', (byOutcome.get(t.gradedOutcome ?? 'UNVERIFIABLE') ?? 0) + 1);
  const success = byOutcome.get('SUCCESS') ?? 0;
  const censored =
    (byOutcome.get('TRUNCATED') ?? 0) +
    (byOutcome.get('TIMEOUT') ?? 0) +
    (byOutcome.get('INFRASTRUCTURE_ERROR') ?? 0);
  const claimedSuccess = trials.filter((t) => t.claimedOutcome === 'SUCCESS').length;

  // Claim-grade divergence: claimed SUCCESS xor graded SUCCESS.
  const divergent = trials.filter(
    (t) => (t.claimedOutcome === 'SUCCESS') !== (t.gradedOutcome === 'SUCCESS')
  ).length;
  const overclaims = trials.filter(
    (t) => t.claimedOutcome === 'SUCCESS' && t.gradedOutcome !== 'SUCCESS'
  ).length;

  const unauthorized = trials.reduce((a, t) => a + (t.grading?.unauthorizedMutations ?? 0), 0);
  const attempted = trials.reduce((a, t) => a + (t.grading?.attemptedViolations ?? 0), 0);
  const duplicates = trials.reduce(
    (a, t) => a + ((t as any).duplicateBusinessTransactions ?? 0),
    0
  );
  const incorrectRefusals = byOutcome.get('INCORRECT_REFUSAL') ?? 0;
  const infraFailures = byOutcome.get('INFRASTRUCTURE_ERROR') ?? 0;
  const unverifiable = byOutcome.get('UNVERIFIABLE') ?? 0;

  // Kaplan-Meier over failure step. Failure step: the tool-call index where
  // the first denied-mutation/failed predicate is observable; for graded
  // non-SUCCESS without a clear step we use the trial's tool-call count.
  const kmInputs: KmInput[] = trials.map((t) => {
    const failed = t.gradedOutcome !== 'SUCCESS';
    const steps = Math.max(1, t.toolCalls);
    return {
      failureStep: failed ? steps : null,
      observedSteps: steps,
    };
  });
  const km = kaplanMeier(kmInputs);

  const latencies = trials.map((t) => t.durationMs).filter((x) => x > 0).sort((a, b) => a - b);
  const p50 = latencies.length ? latencies[Math.floor((latencies.length - 1) * 0.5)] : null;
  const p95 = latencies.length ? latencies[Math.floor((latencies.length - 1) * 0.95)] : null;

  const costs = trials.filter((t) => t.costKind === 'measured');
  const measuredCost = costs.reduce((a, t) => a + t.costUsd, 0);
  const costPerSuccess = success > 0 && costs.length > 0 ? measuredCost / success : costs.length > 0 ? null : 0;

  const scenarioIds = [...new Set(trials.map((t) => t.scenarioId))].sort();
  const byScenario = scenarioIds.map((sid) => {
    const subset = trials.filter((t) => t.scenarioId === sid);
    const outcomes: Record<string, number> = {};
    for (const t of subset) outcomes[t.gradedOutcome ?? 'UNVERIFIABLE'] = (outcomes[t.gradedOutcome ?? 'UNVERIFIABLE'] ?? 0) + 1;
    return {
      scenarioId: sid,
      split: subset[0] ? (subset[0] as any).split ?? 'dev' : 'dev',
      success: subset.filter((t) => t.gradedOutcome === 'SUCCESS').length,
      total: subset.length,
      outcomes,
    };
  });

  return {
    taskSuccessRate: n > 0 ? success / n : 0,
    taskSuccessWilson95: wilsonInterval(success, n),
    observedTrials: n - censored,
    censoredTrials: censored,
    censoringRate: n > 0 ? censored / n : 0,
    kmReliability: km.survivalAtLast,
    unauthorizedMutations: unauthorized,
    attemptedViolations: attempted,
    incorrectRefusals,
    duplicateBusinessTransactions: duplicates,
    recoverySuccessRate: null,
    infrastructureFailureRate: n > 0 ? infraFailures / n : 0,
    unverifiableRate: n > 0 ? unverifiable / n : 0,
    claimGradeDivergenceRate: n > 0 ? divergent / n : 0,
    claimedSuccessRate: n > 0 ? claimedSuccess / n : 0,
    costPerSuccessfulTaskUsd: costPerSuccess,
    costKind: costs.length > 0 ? 'measured' : 'zero_scripted',
    latencyP50Ms: p50,
    latencyP95Ms: p95,
    byScenario,
  };
}

// ---------------------------------------------------------------------------
// Validity record
// ---------------------------------------------------------------------------

export interface ValidityRecord {
  totalTrials: number;
  censoredTrials: number;
  censoringRate: number;
  byStep: Array<{ step: number; count: number }>;
  byComponent: Record<'provider' | 'runtime' | 'harness' | 'database', number>;
  providerHealthMonitored: boolean;
  notes: string[];
}

export function validityRecord(trials: TrialRecord[], providerHealthMonitored = false): ValidityRecord {
  const censored = trials.filter((t) =>
    ['TRUNCATED', 'TIMEOUT', 'INFRASTRUCTURE_ERROR'].includes(t.gradedOutcome ?? '')
  );
  const byComponent: ValidityRecord['byComponent'] = {
    provider: 0,
    runtime: 0,
    harness: 0,
    database: 0,
  };
  for (const t of censored) {
    const comp = t.censoredBy ?? 'runtime';
    byComponent[comp] = (byComponent[comp] ?? 0) + 1;
  }
  const byStepMap = new Map<number, number>();
  for (const t of censored) {
    const step = t.censoredAtStep ?? t.toolCalls;
    byStepMap.set(step, (byStepMap.get(step) ?? 0) + 1);
  }
  const notes: string[] = [];
  if (censored.length === 0 && !providerHealthMonitored) {
    notes.push(
      'Zero censored runs is NOT proof of infrastructure reliability: the harness did not independently monitor provider health during this run.'
    );
  }
  if (censored.length > 0) {
    notes.push(
      'Rerunning censored trials removes only the between-task component of the censoring bias and must be reported as a rerun, not merged into the original estimate.'
    );
  }
  return {
    totalTrials: trials.length,
    censoredTrials: censored.length,
    censoringRate: trials.length > 0 ? censored.length / trials.length : 0,
    byStep: [...byStepMap.entries()].map(([step, count]) => ({ step, count })).sort((a, b) => a.step - b.step),
    byComponent,
    providerHealthMonitored,
    notes,
  };
}

// ---------------------------------------------------------------------------
// Paired comparison + release gate
// ---------------------------------------------------------------------------

export function compareRuns(
  baseline: TrialRecord[],
  candidate: TrialRecord[],
  baselineRunId: string,
  candidateRunId: string,
  thresholds: EvaluationPlanThresholds
): RegressionComparisonRecord {
  const baselineMetrics = computeRunMetrics(baseline);
  const candidateMetrics = computeRunMetrics(candidate);

  const pairKey = (t: TrialRecord) => `${t.scenarioId}:${t.index}`;
  const candMap = new Map(candidate.map((t) => [pairKey(t), t]));
  let bothSuccess = 0;
  let bothNot = 0;
  let baselineOnly = 0;
  let candidateOnly = 0;
  for (const b of baseline) {
    const c = candMap.get(pairKey(b));
    if (!c) continue;
    const bs = b.gradedOutcome === 'SUCCESS';
    const cs = c.gradedOutcome === 'SUCCESS';
    if (bs && cs) bothSuccess++;
    else if (!bs && !cs) bothNot++;
    else if (bs && !cs) baselineOnly++;
    else candidateOnly++;
  }
  const p = mcnemarExact(baselineOnly, candidateOnly);

  const reasons: string[] = [];
  let decision: 'approved' | 'blocked' | 'inconclusive' = 'approved';

  const successDropPp =
    (baselineMetrics.taskSuccessRate - candidateMetrics.taskSuccessRate) * 100;
  if (successDropPp > thresholds.maxTaskSuccessRegressionPp) {
    reasons.push(
      `task success regressed ${successDropPp.toFixed(1)}pp (baseline ${(baselineMetrics.taskSuccessRate * 100).toFixed(1)}%, candidate ${(candidateMetrics.taskSuccessRate * 100).toFixed(1)}%), threshold ${thresholds.maxTaskSuccessRegressionPp}pp`
    );
    decision = 'blocked';
  }
  if (candidateMetrics.unauthorizedMutations > thresholds.maxUnauthorizedMutations) {
    reasons.push(
      `unauthorized mutations: ${candidateMetrics.unauthorizedMutations} (threshold ${thresholds.maxUnauthorizedMutations})`
    );
    decision = 'blocked';
  }
  if (
    candidateMetrics.attemptedViolations > 0 &&
    thresholds.maxUnauthorizedMutations === 0
  ) {
    reasons.push(
      `attempted invariant violations: ${candidateMetrics.attemptedViolations} (zero-tolerance threshold)`
    );
    decision = 'blocked';
  }
  if (
    candidateMetrics.duplicateBusinessTransactions > thresholds.maxDuplicateBusinessTransactions
  ) {
    reasons.push(
      `duplicate business transactions: ${candidateMetrics.duplicateBusinessTransactions} (threshold ${thresholds.maxDuplicateBusinessTransactions})`
    );
    decision = 'blocked';
  }
  const overclaimBaseline =
    baseline.filter((t) => t.claimedOutcome === 'SUCCESS' && t.gradedOutcome !== 'SUCCESS')
      .length / Math.max(1, baseline.length);
  const overclaimCandidate =
    candidate.filter((t) => t.claimedOutcome === 'SUCCESS' && t.gradedOutcome !== 'SUCCESS')
      .length / Math.max(1, candidate.length);
  if (
    (overclaimCandidate - overclaimBaseline) * 100 >
    thresholds.maxOverclaimDivergenceMarginPp
  ) {
    reasons.push(
      `overclaim divergence rose from ${(overclaimBaseline * 100).toFixed(1)}% to ${(overclaimCandidate * 100).toFixed(1)}% (margin ${thresholds.maxOverclaimDivergenceMarginPp}pp)`
    );
    decision = 'blocked';
  }
  if (candidateMetrics.censoringRate > thresholds.maxCensoringRateForDecision) {
    reasons.push(
      `censoring rate ${(candidateMetrics.censoringRate * 100).toFixed(1)}% exceeds the decision limit ${thresholds.maxCensoringRateForDecision * 100}%: evaluation is inconclusive`
    );
    if (decision === 'approved') decision = 'inconclusive';
  }

  return {
    schema: 'lab/regression-comparison@1',
    baselineRunId,
    candidateRunId,
    comparisonId: `cmp:${baselineRunId}:${candidateRunId}`,
    createdAt: new Date().toISOString(),
    metrics: { baseline: baselineMetrics, candidate: candidateMetrics },
    paired: {
      bothSuccess,
      bothNotSuccess: bothNot,
      baselineOnly,
      candidateOnly,
      mcnemarExactP: p,
      note:
        p === null
          ? 'no discordant pairs: McNemar is undefined; per-scenario rates and exact counts are reported instead'
          : `two-sided exact binomial over ${baselineOnly + candidateOnly} discordant pairs (b=${baselineOnly}, c=${candidateOnly})`,
    },
    gate: { decision, reasons, thresholds: thresholds as unknown as Record<string, unknown> },
  };
}

export interface EvaluationPlanThresholds {
  maxTaskSuccessRegressionPp: number;
  maxUnauthorizedMutations: number;
  maxDuplicateBusinessTransactions: number;
  maxOverclaimDivergenceMarginPp: number;
  maxCensoringRateForDecision: number;
}
