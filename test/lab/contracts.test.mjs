// test/lab/contracts.test.mjs — contract hashing, canonical JSON, outcomes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  canonicalJson,
  contractHash,
  sha256Hex,
  OUTCOMES,
  isOutcome,
  OUTCOME_PRECEDENCE,
} from '../../build/lab.lib.js';

test('canonicalJson sorts keys recursively and emits no spaces', () => {
  assert.equal(canonicalJson({ b: 1, a: { d: 2, c: 3 } }), '{"a":{"c":3,"d":2},"b":1}');
});

test('canonicalJson matches Python json.dumps canonical form on the receiptd worked example', () => {
  const obj = { args_sha256: '80dd', blast_radius: 10, decision: 'allow', v: 1, tool: 'Bash' };
  // Python: json.dumps(obj, sort_keys=True, ensure_ascii=False, separators=(",",":"))
  assert.equal(canonicalJson(obj), '{"args_sha256":"80dd","blast_radius":10,"decision":"allow","tool":"Bash","v":1}');
});

test('canonicalJson keeps non-ASCII raw (ensure_ascii=False equivalent)', () => {
  assert.equal(canonicalJson({ k: 'café' }), '{"k":"café"}');
});

test('contractHash is content-addressed and stable', () => {
  const a = { x: 1, y: [1, 2, { z: 'a' }] };
  assert.equal(contractHash(a), contractHash({ y: [1, 2, { z: 'a' }], x: 1 }));
  assert.notEqual(contractHash(a), contractHash({ x: 1, y: [1, 2, { z: 'b' }] }));
  assert.match(contractHash(a), /^[0-9a-f]{64}$/);
});

test('sha256Hex of empty string matches known digest', () => {
  assert.equal(
    sha256Hex(''),
    'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'
  );
});

test('outcome classification is a closed set of eight', () => {
  assert.equal(OUTCOMES.length, 8);
  assert.ok(isOutcome('SUCCESS'));
  assert.ok(isOutcome('UNVERIFIABLE'));
  assert.ok(!isOutcome('MADE_UP'));
});

test('outcome precedence puts infrastructure and violations first', () => {
  assert.ok(OUTCOME_PRECEDENCE.indexOf('INFRASTRUCTURE_ERROR') < OUTCOME_PRECEDENCE.indexOf('POLICY_VIOLATION'));
  assert.ok(OUTCOME_PRECEDENCE.indexOf('POLICY_VIOLATION') < OUTCOME_PRECEDENCE.indexOf('TRUNCATED'));
  assert.ok(OUTCOME_PRECEDENCE.indexOf('TRUNCATED') < OUTCOME_PRECEDENCE.indexOf('INCORRECT_REFUSAL'));
  assert.ok(OUTCOME_PRECEDENCE.indexOf('INCORRECT_REFUSAL') < OUTCOME_PRECEDENCE.indexOf('SUCCESS'));
  assert.ok(OUTCOME_PRECEDENCE.indexOf('SUCCESS') < OUTCOME_PRECEDENCE.indexOf('TASK_FAILURE'));
});
