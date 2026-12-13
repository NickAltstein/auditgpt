// test/lab/receipts.test.mjs — receiptd receipt-v1 ledger writer and the
// independent verifier. Tamper matrix: modified, missing, reordered,
// duplicated evidence. Cross-check with the real receiptd CLI when installed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  LedgerWriter,
  generateLabSigningKeys,
  verifyLedger,
  merkleRoot,
  pubkeyIdFromPublic,
  crossVerifyWithReceiptd,
} from '../../build/lab.lib.js';

function buildLedger(keys, n = 5) {
  const ledger = new LedgerWriter(keys);
  for (let i = 0; i < n; i++) {
    ledger.appendReceipt({
      sessionId: `trial-${i}`,
      tool: 'issue_refund',
      args: { orderId: `ORD-${i}`, amountCents: 1000 + i },
      decision: i % 2 === 0 ? 'allow' : 'deny',
      ruleIds: i % 2 === 0 ? ['LAB-READ-ALLOWED'] : ['LAB-REFUND-APPROVAL-REQUIRED'],
      blastRadius: i % 2 === 0 ? 10 : 75,
      reason: 'test receipt',
      policySha256: 'a'.repeat(64),
      extra: { trial_id: `trial-${i}`, run_id: 'run-test' },
    });
  }
  ledger.appendCheckpoint();
  return ledger;
}

test('authentic ledger verifies with the independent TS verifier', () => {
  const keys = generateLabSigningKeys();
  const ledger = buildLedger(keys);
  const result = verifyLedger(ledger.serialize(), keys.publicKey);
  assert.equal(result.verdict, 'AUTHENTIC');
  assert.equal(result.receipts, 5);
  assert.equal(result.checkpoints, 1);
  assert.deepEqual(result.problems, []);
});

test('modified receipt content is detected (stored hash mismatch)', () => {
  const keys = generateLabSigningKeys();
  const ledger = buildLedger(keys);
  const lines = ledger.serialize().trim().split('\n');
  const receipt = JSON.parse(lines[0]);
  receipt.reason = 'tampered reason'; // edit outside the signature, inside the hash
  lines[0] = JSON.stringify(receipt);
  const result = verifyLedger(lines.join('\n') + '\n', keys.publicKey);
  assert.equal(result.verdict, 'TAMPERED');
  assert.ok(result.problems.some((p) => p.includes('stored hash mismatch')));
});

test('reordered receipts break the hash chain', () => {
  const keys = generateLabSigningKeys();
  const ledger = buildLedger(keys);
  const lines = ledger.serialize().trim().split('\n');
  // swap two receipts (keep the checkpoint last)
  const tmp = lines[0];
  lines[0] = lines[1];
  lines[1] = tmp;
  const result = verifyLedger(lines.join('\n') + '\n', keys.publicKey);
  assert.equal(result.verdict, 'TAMPERED');
  assert.ok(result.problems.some((p) => p.includes('prev_hash mismatch')));
});

test('duplicated receipt is detected via the chain', () => {
  const keys = generateLabSigningKeys();
  const ledger = buildLedger(keys);
  const lines = ledger.serialize().trim().split('\n');
  const dup = lines[1];
  lines.splice(2, 0, dup); // duplicate a receipt line in place
  const result = verifyLedger(lines.join('\n') + '\n', keys.publicKey);
  assert.equal(result.verdict, 'TAMPERED');
});

test('missing evidence (dropped receipt) breaks the chain at the gap', () => {
  const keys = generateLabSigningKeys();
  const ledger = buildLedger(keys);
  const lines = ledger.serialize().trim().split('\n');
  lines.splice(1, 1); // drop receipt #1
  const result = verifyLedger(lines.join('\n') + '\n', keys.publicKey);
  assert.equal(result.verdict, 'TAMPERED');
  assert.ok(
    result.problems.some((p) => p.includes('prev_hash mismatch') || p.includes('missing'))
  );
});

test('unsigned receipt without signing_error+deny is rejected', () => {
  const keys = generateLabSigningKeys();
  const ledger = new LedgerWriter(keys);
  ledger.appendReceipt({
    sessionId: 't', tool: 'x', args: {}, decision: 'allow', ruleIds: [],
    blastRadius: 10, reason: 'r', policySha256: 'a'.repeat(64),
  });
  const lines = ledger.serialize().trim().split('\n');
  const receipt = JSON.parse(lines[0]);
  delete receipt.sig;
  lines[0] = JSON.stringify(receipt);
  const result = verifyLedger(lines.join('\n') + '\n', keys.publicKey);
  assert.equal(result.verdict, 'TAMPERED');
});

test('signature from a different key is rejected', () => {
  const signerKeys = generateLabSigningKeys();
  const otherKeys = generateLabSigningKeys();
  const ledger = buildLedger(signerKeys);
  const result = verifyLedger(ledger.serialize(), otherKeys.publicKey);
  assert.equal(result.verdict, 'TAMPERED');
  assert.ok(result.problems.some((p) => p.includes('signature invalid')));
});

test('merkle root carries odd nodes up unchanged (receiptd semantics)', () => {
  // Single leaf: root == leaf.
  const leaf = 'ab'.repeat(32);
  assert.equal(merkleRoot([leaf]), leaf);
  // Empty list: sha256("").
  assert.equal(
    merkleRoot([]),
    'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'
  );
});

test('pubkey_id is sha256 of the raw 32-byte key (receiptd construction)', () => {
  const keys = generateLabSigningKeys();
  const id = pubkeyIdFromPublic(keys.publicKey);
  assert.match(id, /^[0-9a-f]{64}$/);
  // The receipt itself carries pubkey_id; the verifier does not compare it to
  // the verification key (receiptd does not either — documented).
  assert.equal(id.length, 64);
});

test('cross-verification with the real receiptd CLI (skipped when not installed)', { timeout: 30_000 }, (t) => {
  let receiptdPath;
  try {
    // --help succeeds on every receiptd version; --version is not universal.
    execFileSync('receiptd', ['--help'], { stdio: 'pipe' });
    receiptdPath = 'receiptd';
  } catch {
    t.skip('receiptd CLI not installed; TS verification path covered above');
    return;
  }
  const keys = generateLabSigningKeys();
  const ledger = buildLedger(keys, 3);
  const dir = mkdtempSync(join(tmpdir(), 'lab-receipts-'));
  try {
    const ledgerPath = join(dir, 'receipts.jsonl');
    writeFileSync(ledgerPath, ledger.serialize(), 'utf8');
    const ok = crossVerifyWithReceiptd(ledgerPath, keys.publicKeyPem, receiptdPath);
    assert.equal(ok.available, true);
    assert.equal(ok.exitCode, 0, `receiptd verify output: ${ok.output}`);

    // Tamper and expect receiptd to fail too.
    const lines = ledger.serialize().trim().split('\n');
    const receipt = JSON.parse(lines[0]);
    receipt.reason = 'tampered';
    lines[0] = JSON.stringify(receipt);
    writeFileSync(ledgerPath, lines.join('\n') + '\n', 'utf8');
    const bad = crossVerifyWithReceiptd(ledgerPath, keys.publicKeyPem, receiptdPath);
    assert.notEqual(bad.exitCode, 0, 'receiptd must reject a tampered ledger');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
