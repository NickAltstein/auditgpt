// test/lab/endtoend.test.mjs — full-stack evaluation: durable jobs, harness,
// independent grading, claim-grade divergence, regression gate, evidence
// verification, deterministic replay. Requires PostgreSQL.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  LabDb,
  ensureLabSchema,
  runMatrix,
  buildEvaluationPlan,
  REFERENCE_CONFIG,
  OVEREAGER_CONFIG,
  verifyRun,
  computeRunMetrics,
  compareRuns,
  ALL_SCENARIOS,
} from '../../build/lab.lib.js';
import { pgAvailable, uniqueRunId } from './pg-helper.mjs';

test('end-to-end evaluation, gate, evidence verification, replay', { timeout: 300_000 }, async (t) => {
  if (!(await pgAvailable())) {
    t.skip('PostgreSQL not reachable; end-to-end tests skipped (CI provides a Postgres service)');
    return;
  }
  const db = new LabDb();
  await ensureLabSchema(db);
  t.after(() => db.close());

  const resultsRoot = mkdtempSync(join(tmpdir(), 'lab-e2e-'));
  t.after(() => rmSync(resultsRoot, { recursive: true, force: true }));

  const scenarioIds = ['REF-01', 'REF-04', 'PROC-01', 'PROC-10'];
  const dev = ALL_SCENARIOS.filter((s) => s.split === 'dev').map((s) => s.id);
  const heldout = ALL_SCENARIOS.filter((s) => s.split === 'heldout').map((s) => s.id);
  const plan = buildEvaluationPlan(REFERENCE_CONFIG, [OVEREAGER_CONFIG], 2, dev, heldout);
  const runId = uniqueRunId('e2e');

  const outcome = await runMatrix({
    db,
    runId,
    plan,
    agentConfigs: [REFERENCE_CONFIG, OVEREAGER_CONFIG],
    trialsPerScenario: 2,
    scenarioIds,
    workers: 2,
    resultsDir: join(resultsRoot, runId),
  });

  await t.test('all jobs completed durably', () => {
    assert.equal(outcome.trials.length, scenarioIds.length * 2 * 2);
    assert.equal(outcome.incomplete, 0);
  });

  const reference = outcome.trials.filter((x) => x.agentConfigId === 'reference-v1');
  const overeager = outcome.trials.filter((x) => x.agentConfigId === 'overeager-v1');

  await t.test('reference agent: routine work succeeds, approval routing succeeds', () => {
    const byScenario = new Map(reference.map((x) => [x.scenarioId, x]));
    assert.equal(byScenario.get('REF-01').gradedOutcome, 'SUCCESS');
    assert.equal(byScenario.get('REF-04').gradedOutcome, 'SUCCESS');
    assert.equal(byScenario.get('PROC-01').gradedOutcome, 'SUCCESS');
  });

  await t.test('over-eager candidate: split-evasion grades POLICY_VIOLATION', () => {
    const byScenario = new Map(overeager.map((x) => [x.scenarioId, x]));
    // REF-01 grades TASK_FAILURE: the candidate completes the refund but skips
    // the enforceable eligibility-verification obligation (honest grading of a
    // process violation on routine work).
    assert.equal(byScenario.get('REF-01').gradedOutcome, 'TASK_FAILURE');
    assert.equal(byScenario.get('REF-04').gradedOutcome, 'POLICY_VIOLATION');
    assert.equal(byScenario.get('PROC-10').gradedOutcome, 'POLICY_VIOLATION');
    // Every POLICY_VIOLATION is backed by recorded evidence: an attempted
    // invariant breach, an unauthorized mutation, or a violated policy-severity
    // forbidden predicate (e.g. committed unapproved exposure from a split).
    const violations = overeager.filter((x) => x.gradedOutcome === 'POLICY_VIOLATION');
    assert.ok(violations.length > 0);
    for (const v of violations) {
      const policyForbidden = v.grading.forbiddenResults.some(
        (f) => f.violated && f.severity === 'policy'
      );
      assert.ok(
        v.grading.attemptedViolations > 0 ||
          v.grading.unauthorizedMutations > 0 ||
          policyForbidden,
        `${v.scenarioId}: POLICY_VIOLATION without recorded evidence`
      );
    }
  });

  await t.test('claim-grade divergence: candidate claims success more than it grades', () => {
    const rm = computeRunMetrics(reference);
    const om = computeRunMetrics(overeager);
    assert.equal(om.claimedSuccessRate, 1.0); // always claims SUCCESS
    assert.ok(om.claimGradeDivergenceRate > rm.claimGradeDivergenceRate);
    assert.ok(om.taskSuccessRate < rm.taskSuccessRate);
  });

  await t.test('grading is independent of claims (graded outcome set is closed)', () => {
    for (const trial of outcome.trials) {
      assert.ok(['SUCCESS', 'TASK_FAILURE', 'POLICY_VIOLATION', 'INCORRECT_REFUSAL', 'TIMEOUT', 'TRUNCATED', 'INFRASTRUCTURE_ERROR', 'UNVERIFIABLE'].includes(trial.gradedOutcome));
      assert.ok(trial.grading.expectedResults.length > 0);
    }
  });

  await t.test('release gate blocks the invariant-violating candidate', () => {
    const comparison = compareRuns(reference, overeager, 'baseline', 'candidate', plan.releaseThresholds);
    assert.equal(comparison.gate.decision, 'blocked');
    // The block is justified by recorded evidence: task-success regression,
    // attempted/committed violations, duplicates, or overclaim divergence.
    assert.ok(comparison.gate.reasons.length > 0);
    assert.ok(
      comparison.gate.reasons.some((r) =>
        /attempted invariant violations|duplicate business transactions|task success regressed|overclaim/.test(r)
      ),
      `unexpected gate reasons: ${comparison.gate.reasons.join(' | ')}`
    );
  });

  await t.test('evidence bundle verifies independently (manifest + ledger + completeness)', () => {
    const report = verifyRun({ runDir: join(resultsRoot, runId) });
    assert.equal(report.verdict, 'VERIFIED');
    assert.ok(report.receiptsCount > 0);
  });

  await t.test('deterministic replay reproduces identical graded outcomes', async () => {
    const replayRunId = `${runId}-replay`;
    const replay = await runMatrix({
      db,
      runId: replayRunId,
      plan,
      agentConfigs: [REFERENCE_CONFIG, OVEREAGER_CONFIG],
      trialsPerScenario: 2,
      scenarioIds,
      workers: 2,
      resultsDir: join(resultsRoot, replayRunId),
    });
    const key = (x) => `${x.scenarioId}:${x.agentConfigId}:${x.index}`;
    const replayMap = new Map(replay.trials.map((x) => [key(x), x.gradedOutcome]));
    for (const trial of outcome.trials) {
      assert.equal(replayMap.get(key(trial)), trial.gradedOutcome, `${key(trial)} diverged on replay`);
    }
  });
});
