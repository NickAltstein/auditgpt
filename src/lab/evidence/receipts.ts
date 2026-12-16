// src/lab/evidence/receipts.ts
// Receiptd receipt-v1 ledger: writer and independent verifier.
//
// This module implements the ledger format specified in
// NickAltstein/receiptd docs/receipt-format.md as of commit bb65eb4:
//   - eleven signed fields, Ed25519 over their canonical JSON
//   - receipt hash = SHA-256 of canonical JSON minus {hash, receipt_sha256}
//   - hash chain over receipts (checkpoints are not links)
//   - checkpoints: signed {from_seq, merkle_root, prev_checkpoint_hash, to_seq},
//     Merkle root with odd nodes carried up unchanged
//   - unsigned receipts are valid only with signing_error=true and decision=deny
//
// The lab's authorization layer is the "host" that decides; each decision becomes
// one receipt. Extra fields (trial/run/scenario identity) ride inside the receipt
// hash and outside the signature, exactly as receiptd's own latency_ms does.
//
// Verification here is an INDEPENDENT implementation (not a receiptd import);
// where the receiptd CLI is installed, `crossVerifyWithReceiptd()` runs the real
// `receiptd verify --allow-unanchored` against the same ledger as a compatibility
// check. A signature proves the authorization decision was recorded; it does NOT
// prove a business action occurred — that is what StateMutationRecords and
// independent state inspection are for.
import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  sign as cryptoSign,
  verify as cryptoVerify,
  KeyObject,
} from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { canonicalJson, sha256Hex } from '../contracts';

export const GENESIS_HASH = '0'.repeat(64);

/** The eleven signed field names, per receiptd SIGNABLE_RECEIPT_FIELDS. */
const SIGNABLE_RECEIPT_FIELDS = [
  'v',
  'ts',
  'session_id',
  'tool',
  'args_sha256',
  'decision',
  'rule_ids',
  'blast_radius',
  'reason',
  'policy_sha256',
  'prev_hash',
] as const;

export interface ReceiptInput {
  /** Trial id (receiptd's session_id slot). */
  sessionId: string;
  tool: string;
  args: Record<string, unknown>;
  decision: 'allow' | 'deny';
  ruleIds: string[];
  blastRadius: number;
  reason: string;
  policySha256: string;
  /** Extra identity fields (inside receipt hash, outside signature). */
  extra?: Record<string, unknown>;
}

export interface CheckpointRecord {
  type: 'checkpoint';
  from_seq: number;
  to_seq: number;
  merkle_root: string;
  prev_checkpoint_hash: string;
  sig: string;
  pubkey_id: string;
  hash: string;
  checkpoint_hash: string;
}

export type LedgerLine = Record<string, unknown> | CheckpointRecord;

// ---------------------------------------------------------------------------
// Keys
// ---------------------------------------------------------------------------

export interface LabSigningKeys {
  privateKeyPem: string;
  publicKeyPem: string;
  /** SHA-256 of the raw 32-byte public key (receiptd's pubkey_id). */
  pubkeyId: string;
  privateKey: KeyObject;
  publicKey: KeyObject;
}

export function generateLabSigningKeys(): LabSigningKeys {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const privateKeyPem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  const publicKeyPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
  return {
    privateKeyPem,
    publicKeyPem,
    pubkeyId: pubkeyIdFromPublic(publicKey),
    privateKey,
    publicKey,
  };
}

/** pubkey_id: SHA-256 of the raw 32-byte Ed25519 public key. */
export function pubkeyIdFromPublic(publicKey: KeyObject): string {
  const der = publicKey.export({ type: 'spki', format: 'der' }) as Buffer;
  // Ed25519 SPKI is 44 bytes: 12-byte header + 32-byte raw key.
  const raw = der.subarray(der.length - 32);
  return sha256Hex(raw);
}

export function keysFromPem(privateKeyPem: string): LabSigningKeys {
  const privateKey = createPrivateKey(privateKeyPem);
  const publicKey = createPublicKey(privateKey);
  const publicKeyPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
  return {
    privateKeyPem,
    publicKeyPem,
    pubkeyId: pubkeyIdFromPublic(publicKey),
    privateKey,
    publicKey,
  };
}

// ---------------------------------------------------------------------------
// Merkle root (receiptd semantics: odd node carried up unchanged)
// ---------------------------------------------------------------------------

export function merkleRoot(leaves: string[]): string {
  if (leaves.length === 0) return sha256Hex(Buffer.alloc(0));
  let level: Buffer[] = leaves.map((h) => Buffer.from(h, 'hex'));
  while (level.length > 1) {
    const next: Buffer[] = [];
    for (let i = 0; i < level.length; i += 2) {
      if (i + 1 < level.length) {
        next.push(createHash('sha256').update(Buffer.concat([level[i], level[i + 1]])).digest());
      } else {
        next.push(level[i]); // odd node carried up, not duplicated
      }
    }
    level = next;
  }
  return level[0].toString('hex');
}

// ---------------------------------------------------------------------------
// Ledger writer
// ---------------------------------------------------------------------------

export class LedgerWriter {
  private lines: string[] = [];
  private receiptCount = 0;
  private lastReceiptHash = GENESIS_HASH;
  private lastCheckpointHash = GENESIS_HASH;
  private uncheckpointed: string[] = [];
  private checkpointRecords = 0;

  constructor(private readonly keys: LabSigningKeys) {}

  get receipts(): number {
    return this.receiptCount;
  }

  get lastHash(): string {
    return this.lastReceiptHash;
  }

  get checkpointCount(): number {
    return this.checkpointRecords;
  }

  appendReceipt(input: ReceiptInput): Record<string, unknown> {
    const seq = ++this.receiptCount;
    const ts = new Date().toISOString();
    const argsSha = sha256Hex(canonicalJson(input.args ?? {}));
    const signed: Record<string, unknown> = {
      v: 1,
      ts,
      session_id: input.sessionId,
      tool: input.tool,
      args_sha256: argsSha,
      decision: input.decision,
      rule_ids: input.ruleIds,
      blast_radius: input.blastRadius,
      reason: input.reason,
      policy_sha256: input.policySha256,
      prev_hash: this.lastReceiptHash,
    };
    const sig = cryptoSign(
      null,
      Buffer.from(canonicalJson(signed), 'utf8'),
      this.keys.privateKey
    ).toString('base64');

    const receipt: Record<string, unknown> = {
      ...signed,
      sig,
      pubkey_id: this.keys.pubkeyId,
      seq,
      tool_name: input.tool,
      blast_radius_score: input.blastRadius,
      triggered_rules: input.ruleIds,
      prev_receipt_hash: signed.prev_hash,
      ...(input.extra ?? {}),
    };
    const hash = sha256Hex(canonicalJson(stripDigests(receipt)));
    receipt.hash = hash;
    receipt.receipt_sha256 = hash;

    this.lastReceiptHash = hash;
    this.uncheckpointed.push(hash);
    this.lines.push(JSON.stringify(receipt));
    return receipt;
  }

  /** Append a signed checkpoint covering all uncheckpointed receipts. */
  appendCheckpoint(): CheckpointRecord {
    if (this.uncheckpointed.length === 0) {
      throw new Error('cannot checkpoint an empty range');
    }
    const fromSeq = this.receiptCount - this.uncheckpointed.length + 1;
    const toSeq = this.receiptCount;
    const signed = {
      from_seq: fromSeq,
      merkle_root: merkleRoot(this.uncheckpointed),
      prev_checkpoint_hash: this.lastCheckpointHash,
      to_seq: toSeq,
    };
    const sig = cryptoSign(
      null,
      Buffer.from(canonicalJson(signed), 'utf8'),
      this.keys.privateKey
    ).toString('base64');
    const cp: Record<string, unknown> = {
      type: 'checkpoint',
      ...signed,
      sig,
      pubkey_id: this.keys.pubkeyId,
    };
    const hash = sha256Hex(canonicalJson(stripDigests(cp)));
    cp.hash = hash;
    cp.checkpoint_hash = hash;
    this.lastCheckpointHash = hash;
    this.uncheckpointed = [];
    this.checkpointRecords++;
    this.lines.push(JSON.stringify(cp));
    return cp as unknown as CheckpointRecord;
  }

  serialize(): string {
    return this.lines.length > 0 ? this.lines.join('\n') + '\n' : '';
  }
}

function stripDigests(obj: Record<string, unknown>): Record<string, unknown> {
  const out = { ...obj };
  delete out.hash;
  delete out.receipt_sha256;
  delete out.checkpoint_hash;
  return out;
}

// ---------------------------------------------------------------------------
// Independent verifier
// ---------------------------------------------------------------------------

export interface VerificationResult {
  verdict: 'AUTHENTIC' | 'TAMPERED' | 'INVALID';
  receipts: number;
  checkpoints: number;
  unsignedDenyAccepted: number;
  problems: string[];
  uncheckpointedTail?: { from: number; to: number };
}

/**
 * Offline verification per receiptd verify --ledger semantics
 * (--allow-unanchored: no local anchor state is consulted).
 */
export function verifyLedger(
  ledgerText: string,
  publicKey: KeyObject
): VerificationResult {
  const problems: string[] = [];
  let receipts = 0;
  let checkpoints = 0;
  let unsignedDenyAccepted = 0;
  let receiptChain = GENESIS_HASH;
  let checkpointChain = GENESIS_HASH;
  const hashBySeq = new Map<number, string>();

  if (ledgerText.trim() === '') {
    return { verdict: 'AUTHENTIC', receipts: 0, checkpoints: 0, unsignedDenyAccepted: 0, problems: [] };
  }

  const lines = ledgerText.split('\n').filter((l) => l.trim() !== '');
  for (let i = 0; i < lines.length; i++) {
    let line: Record<string, unknown>;
    try {
      line = JSON.parse(lines[i]);
    } catch {
      return {
        verdict: 'INVALID',
        receipts,
        checkpoints,
        unsignedDenyAccepted,
        problems: [`line ${i + 1}: not JSON`],
      };
    }

    if (line.type === 'checkpoint') {
      checkpoints++;
      const cp = line as unknown as CheckpointRecord;
      if (cp.prev_checkpoint_hash !== checkpointChain) {
        problems.push(`checkpoint ${checkpoints}: prev_checkpoint_hash mismatch`);
      }
      const signedSubset: Record<string, unknown> = {};
      for (const k of ['from_seq', 'to_seq', 'merkle_root', 'prev_checkpoint_hash']) {
        signedSubset[k] = line[k];
      }
      if (typeof cp.sig === 'string' && cp.sig.length > 0) {
        const ok = cryptoVerify(
          null,
          Buffer.from(canonicalJson(signedSubset), 'utf8'),
          publicKey,
          Buffer.from(cp.sig, 'base64')
        );
        if (!ok) problems.push(`checkpoint ${checkpoints}: signature invalid`);
      }
      const leaves: string[] = [];
      for (let s = cp.from_seq; s <= cp.to_seq; s++) {
        const h = hashBySeq.get(s);
        if (h === undefined) {
          problems.push(`checkpoint ${checkpoints}: receipt seq ${s} missing before checkpoint`);
        } else {
          leaves.push(h);
        }
      }
      if (leaves.length === cp.to_seq - cp.from_seq + 1 && merkleRoot(leaves) !== cp.merkle_root) {
        problems.push(`checkpoint ${checkpoints}: merkle root mismatch`);
      }
      const digest = sha256Hex(canonicalJson(stripDigests(line)));
      const stored = (line.hash as string) || (line.checkpoint_hash as string);
      if (stored !== undefined && stored !== digest) {
        problems.push(`checkpoint ${checkpoints}: stored hash mismatch`);
      }
      checkpointChain = digest;
      continue;
    }

    // Receipt line.
    receipts++;
    const prevHash = (line.prev_hash as string) || (line.prev_receipt_hash as string);
    if (prevHash !== receiptChain) {
      problems.push(`receipt #${receipts}: prev_hash mismatch (chain broken)`);
    }
    const digest = sha256Hex(canonicalJson(stripDigests(line)));
    const stored = (line.hash as string) || (line.receipt_sha256 as string);
    const effective = stored !== undefined ? stored : digest;
    if (stored !== undefined && stored !== digest) {
      problems.push(`receipt #${receipts}: stored hash mismatch (modified content)`);
    }

    if (typeof line.sig === 'string') {
      const signedSubset: Record<string, unknown> = {};
      for (const k of SIGNABLE_RECEIPT_FIELDS) {
        if (line[k] !== undefined) signedSubset[k] = line[k];
      }
      const ok = cryptoVerify(
        null,
        Buffer.from(canonicalJson(signedSubset), 'utf8'),
        publicKey,
        Buffer.from(line.sig, 'base64')
      );
      if (!ok) problems.push(`receipt #${receipts}: signature invalid`);
    } else {
      if (line.signing_error !== true || line.decision !== 'deny') {
        problems.push(`receipt #${receipts}: unsigned receipt without signing_error+deny`);
      } else {
        unsignedDenyAccepted++;
      }
    }

    receiptChain = effective;
    const seq = typeof line.seq === 'number' ? (line.seq as number) : receipts;
    hashBySeq.set(seq, effective);
  }

  // Uncheckpointed tail: receipts after the highest to_seq.
  let uncheckpointedTail: VerificationResult['uncheckpointedTail'];
  let maxToSeq = 0;
  for (const l of lines) {
    if (!l.includes('"checkpoint"')) continue;
    try {
      const cp = JSON.parse(l);
      if (cp.type === 'checkpoint') maxToSeq = Math.max(maxToSeq, cp.to_seq);
    } catch {
      /* handled above */
    }
  }
  if (receipts > maxToSeq) {
    uncheckpointedTail = { from: maxToSeq + 1, to: receipts };
  }

  return {
    verdict: problems.length === 0 ? 'AUTHENTIC' : 'TAMPERED',
    receipts,
    checkpoints,
    unsignedDenyAccepted,
    problems,
    uncheckpointedTail,
  };
}

// ---------------------------------------------------------------------------
// Cross-verification with the real receiptd CLI, when installed
// ---------------------------------------------------------------------------

export function crossVerifyWithReceiptd(
  ledgerPath: string,
  publicKeyPem: string,
  receiptdBinary = 'receiptd'
): { available: boolean; exitCode: number | null; output: string } {
  try {
    const output = execFileSync(
      receiptdBinary,
      ['verify', '--ledger', ledgerPath, '--pubkey', publicKeyPem, '--allow-unanchored'],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }
    );
    return { available: true, exitCode: 0, output };
  } catch (err: any) {
    if (err.code === 'ENOENT') {
      return { available: false, exitCode: null, output: 'receiptd CLI not installed' };
    }
    return {
      available: true,
      exitCode: err.status ?? -1,
      output: `${err.stdout ?? ''}${err.stderr ?? ''}`.trim(),
    };
  }
}
