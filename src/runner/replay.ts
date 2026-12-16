/**
 * Deterministic Record/Replay Cache & Statistical Eval Utilities (src/runner/replay.ts)
 *
 * Provides:
 *  - Deterministic SHA-256 keyed HTTP response recording & replay for zero-cost CI runs
 *  - Token & USD cost budget guardrails
 *  - Wilson score 95% confidence interval for non-deterministic pass@k agent evals
 */
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';

export interface ReplayRecord {
  key: string;
  recordedAt: string;
  requestSummary: { endpoint: string; messageCount: number };
  response: {
    ok: boolean;
    status: number;
    data: unknown;
    rawText: string;
    durationMs: number;
  };
}

export interface BudgetLimits {
  maxCostUsd?: number;
  maxTokens?: number;
}

export interface BudgetState {
  totalCostUsd: number;
  totalTokens: number;
}

export function computeReplayKey(
  endpoint: string,
  messages: unknown[],
  tools?: unknown[]
): string {
  const canonical = JSON.stringify({ endpoint, messages, tools: tools ?? null });
  return crypto.createHash('sha256').update(canonical, 'utf-8').digest('hex');
}

export class ReplayCassette {
  private readonly filePath: string;
  private readonly records: Map<string, ReplayRecord> = new Map();

  constructor(filePath: string) {
    this.filePath = path.resolve(filePath);
    if (fs.existsSync(this.filePath)) {
      const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf-8')) as ReplayRecord[];
      for (const rec of parsed) {
        this.records.set(rec.key, rec);
      }
    }
  }

  get(key: string): ReplayRecord | undefined {
    return this.records.get(key);
  }

  set(record: ReplayRecord): void {
    this.records.set(record.key, record);
  }

  save(): void {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    const sorted = Array.from(this.records.values()).sort((a, b) =>
      a.key.localeCompare(b.key)
    );
    fs.writeFileSync(this.filePath, JSON.stringify(sorted, null, 2) + '\n', 'utf-8');
  }

  get size(): number {
    return this.records.size;
  }
}

export function checkBudget(
  state: BudgetState,
  limits: BudgetLimits
): { withinBudget: boolean; reason?: string } {
  if (limits.maxCostUsd !== undefined && state.totalCostUsd > limits.maxCostUsd) {
    return {
      withinBudget: false,
      reason: `Cost budget exceeded: $${state.totalCostUsd.toFixed(4)} > $${limits.maxCostUsd.toFixed(4)}`,
    };
  }
  if (limits.maxTokens !== undefined && state.totalTokens > limits.maxTokens) {
    return {
      withinBudget: false,
      reason: `Token budget exceeded: ${state.totalTokens} > ${limits.maxTokens}`,
    };
  }
  return { withinBudget: true };
}

/**
 * Wilson score confidence interval (default z = 1.96 for 95% CI) for pass rates.
 */
export function wilsonInterval(
  successes: number,
  trials: number,
  z: number = 1.96
): { rate: number; lower: number; upper: number } {
  if (trials <= 0) {
    return { rate: 0, lower: 0, upper: 0 };
  }
  const p = successes / trials;
  const z2 = z * z;
  const denom = 1 + z2 / trials;
  const center = (p + z2 / (2 * trials)) / denom;
  const half = (z * Math.sqrt((p * (1 - p) + z2 / (4 * trials)) / trials)) / denom;
  return {
    rate: Number(p.toFixed(4)),
    lower: Number(Math.max(0, center - half).toFixed(4)),
    upper: Number(Math.min(1, center + half).toFixed(4)),
  };
}
