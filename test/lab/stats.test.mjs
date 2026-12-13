// test/lab/stats.test.mjs — statistics against known values.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  wilsonInterval,
  mcnemarExact,
  kaplanMeier,
  validityRecord,
} from '../../build/lab.lib.js';

test('Wilson 95% interval matches reference computation', () => {
  // n=100, successes=90 (classic example).
  const [lo, hi] = wilsonInterval(90, 100);
  assert.ok(Math.abs(lo - 0.8264) < 0.001, `lower ${lo}`);
  assert.ok(Math.abs(hi - 0.9449) < 0.001, `upper ${hi}`);
});

test('Wilson interval at extremes', () => {
  assert.deepEqual(wilsonInterval(0, 10).map((x) => x === 0 ? 0 : x), [0, wilsonInterval(0, 10)[1]]);
  assert.equal(wilsonInterval(10, 10)[0] > 0.6, true);
  assert.deepEqual(wilsonInterval(0, 0), [0, 1]);
});

test('McNemar exact test matches exact binomial', () => {
  // b=10, c=0: two-sided p = 2 * (1/2)^10 = 0.001953125
  assert.ok(Math.abs((mcnemarExact(10, 0) ?? 1) - 0.001953125) < 1e-9);
  // b=1, c=1: p = 1 (no evidence)
  assert.ok(Math.abs((mcnemarExact(1, 1) ?? 0) - 1) < 1e-9);
  // b=8, c=2: P(X<=2)*2 under Bin(10, .5) = (1+10+45)/1024*2
  assert.ok(Math.abs((mcnemarExact(8, 2) ?? 0) - (56 / 1024) * 2) < 1e-9);
  // no discordant pairs: undefined
  assert.equal(mcnemarExact(0, 0), null);
});

test('Kaplan-Meier matches a hand-computed example', () => {
  // 4 trials: fail at step 2, fail at step 3, censored at step 3, survive to 4.
  const km = kaplanMeier([
    { failureStep: 2, observedSteps: 2 },
    { failureStep: 3, observedSteps: 3 },
    { failureStep: null, observedSteps: 3 },
    { failureStep: null, observedSteps: 4 },
  ]);
  const step2 = km.curve.find((c) => c.t === 2);
  assert.equal(step2.survival, 0.75); // 1 - 1/4
  const step3 = km.curve.find((c) => c.t === 3);
  // at risk at 3: trials with observedSteps >= 3 => 3; failures 1 => 0.75 * (1 - 1/3) = 0.5
  assert.ok(Math.abs(step3.survival - 0.5) < 1e-12);
  assert.equal(km.survivalAtLast, 0.5);
});

test('validity record states the zero-censoring caveat without provider monitoring', () => {
  const v = validityRecord([
    { gradedOutcome: 'SUCCESS', toolCalls: 3 },
    { gradedOutcome: 'SUCCESS', toolCalls: 4 },
  ], false);
  assert.equal(v.censoredTrials, 0);
  assert.ok(v.notes.some((n) => n.includes('NOT proof of infrastructure reliability')));
});

test('validity record states the rerun rule when censored trials exist', () => {
  const v = validityRecord([
    { gradedOutcome: 'TRUNCATED', toolCalls: 2, censoredBy: 'runtime', censoredAtStep: 2 },
    { gradedOutcome: 'SUCCESS', toolCalls: 3 },
  ], false);
  assert.equal(v.censoredTrials, 1);
  assert.equal(v.censoringRate, 0.5);
  assert.equal(v.byComponent.runtime, 1);
  assert.ok(v.notes.some((n) => n.includes('between-task component')));
  assert.deepEqual(v.byStep, [{ step: 2, count: 1 }]);
});
