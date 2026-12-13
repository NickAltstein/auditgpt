// src/lab/commands/verify.ts — `auditgpt lab verify`
// Independent offline verification of a run's evidence bundle:
//   1. manifest file hashes (every listed file matches its sha256)
//   2. receipt ledger: chain, hashes, Ed25519 signatures, Merkle checkpoints
//      (independent TypeScript implementation of the receiptd verify rules)
//   3. evidence completeness: every graded trial with tool calls has receipts
//   4. trial record integrity: outcomes are in the closed classification set
//   5. optional cross-verification with the real `receiptd` CLI
// Incomplete evidence is reported as UNVERIFIABLE, never silently accepted.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createPublicKey } from 'node:crypto';
import type { EvidenceManifestRecord, TrialRecord } from '../contracts';
import { sha256Hex, isOutcome } from '../contracts';
import {
  verifyLedger,
  crossVerifyWithReceiptd,
} from '../evidence/receipts';

export interface VerifyOptions {
  runDir: string;
  receiptdBinary?: string;
  crossCheck?: boolean;
}

export interface VerifyReport {
  verdict: 'VERIFIED' | 'UNVERIFIABLE' | 'TAMPERED';
  exitCode: number;
  lines: string[];
  problems: string[];
  receiptsCount: number;
  unverifiableTrials: string[];
}

export function verifyRun(options: VerifyOptions): VerifyReport {
  const { runDir } = options;
  const lines: string[] = [];
  const problems: string[] = [];

  // --- Manifest ------------------------------------------------------------
  const manifestPath = join(runDir, 'manifest.json');
  if (!existsSync(manifestPath)) {
    return {
      verdict: 'UNVERIFIABLE',
      exitCode: 1,
      lines: [`evidence manifest missing: ${manifestPath}`],
      problems: ['manifest missing'],
      receiptsCount: 0,
      unverifiableTrials: [],
    };
  }
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as EvidenceManifestRecord;
  lines.push(`manifest: ${manifest.runId} (plan ${manifest.planHash.slice(0, 12)}…)`);

  for (const f of manifest.files) {
    if (!existsSync(f.path)) {
      problems.push(`manifest file missing: ${f.path}`);
      continue;
    }
    const actual = sha256Hex(readFileSync(f.path));
    if (actual !== f.sha256) {
      problems.push(`hash mismatch for ${f.path}: manifest ${f.sha256.slice(0, 12)}… != actual ${actual.slice(0, 12)}…`);
    }
  }
  lines.push(`files: ${manifest.files.length} hashed, ${problems.length === 0 ? 'all match' : 'MISMATCH'}`);

  // --- Receipt ledger --------------------------------------------------------
  const receiptsPath = join(runDir, 'receipts.jsonl');
  const ledgerText = existsSync(receiptsPath) ? readFileSync(receiptsPath, 'utf8') : '';
  const publicKey = createPublicKey(manifest.receiptsPublicKeyPem);
  const ledgerResult = verifyLedger(ledgerText, publicKey);
  lines.push(
    `ledger: ${ledgerResult.receipts} receipts, ${ledgerResult.checkpoints} checkpoint(s), verdict ${ledgerResult.verdict}`
  );
  if (ledgerResult.unsignedDenyAccepted > 0) {
    lines.push(`  unsigned deny receipts accepted: ${ledgerResult.unsignedDenyAccepted}`);
  }
  if (ledgerResult.uncheckpointedTail) {
    lines.push(
      `  warning: uncheckpointed tail receipts ${ledgerResult.uncheckpointedTail.from}-${ledgerResult.uncheckpointedTail.to} (hash- and signature-checked, outside any signed Merkle root)`
    );
  }
  for (const p of ledgerResult.problems) problems.push(`ledger: ${p}`);

  // --- Trial records ---------------------------------------------------------
  const trialsPath = join(runDir, 'trials.jsonl');
  const trials: TrialRecord[] = existsSync(trialsPath)
    ? trialsContentToTrials(readFileSync(trialsPath, 'utf8'))
    : [];
  const receiptTrialIds = new Set(
    ledgerText
      .split('\n')
      .filter((l) => l.trim() !== '' && !l.includes('"checkpoint"'))
      .map((l) => {
        try {
          return (JSON.parse(l).trial_id ?? '') as string;
        } catch {
          return '';
        }
      })
      .filter(Boolean)
  );
  const unverifiableTrials: string[] = [];
  for (const t of trials) {
    if (t.gradedOutcome !== null && !isOutcome(t.gradedOutcome)) {
      problems.push(`trial ${t.trialId}: graded outcome outside the classification set`);
    }
    if (t.gradedOutcome === 'UNVERIFIABLE') {
      unverifiableTrials.push(t.trialId);
    }
    if (t.toolCalls > 0 && !receiptTrialIds.has(t.trialId)) {
      problems.push(`trial ${t.trialId}: ${t.toolCalls} tool calls but no receipts (evidence incomplete)`);
      unverifiableTrials.push(t.trialId);
    }
  }
  lines.push(
    `trials: ${trials.length} records, ${unverifiableTrials.length} unverifiable`
  );

  // --- Optional cross-check with the real receiptd CLI ----------------------
  if (options.crossCheck) {
    const cross = crossVerifyWithReceiptd(
      receiptsPath,
      manifest.receiptsPublicKeyPem,
      options.receiptdBinary
    );
    if (!cross.available) {
      lines.push('cross-check: receiptd CLI not installed (skipped; TS verification stands)');
    } else {
      lines.push(`cross-check (receiptd verify --allow-unanchored): exit ${cross.exitCode}`);
      if (cross.exitCode !== 0) {
        problems.push(`receiptd cross-verification failed: ${cross.output.slice(0, 300)}`);
      }
    }
  }

  const verdict: VerifyReport['verdict'] =
    problems.length === 0 ? 'VERIFIED' : ledgerResult.verdict === 'TAMPERED' ? 'TAMPERED' : 'UNVERIFIABLE';
  lines.push(`VERDICT: ${verdict}`);
  for (const p of problems) lines.push(`  problem: ${p}`);

  return {
    verdict,
    exitCode: problems.length === 0 ? 0 : 1,
    lines,
    problems,
    receiptsCount: ledgerResult.receipts,
    unverifiableTrials: [...new Set(unverifiableTrials)],
  };
}

function trialsContentToTrials(text: string): TrialRecord[] {
  return text
    .split('\n')
    .filter((l) => l.trim() !== '')
    .map((l) => JSON.parse(l) as TrialRecord);
}
