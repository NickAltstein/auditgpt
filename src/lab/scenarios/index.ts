// src/lab/scenarios/index.ts
// Scenario registry. The scored dataset is frozen by content hash before any
// candidate is evaluated (see runtime/plan.ts and EVALUATION_PLAN.md).
import type { EnvironmentId, ScenarioContract } from '../contracts';
import { contractHash } from '../contracts';
import { REFUND_SCENARIOS } from './refund';
import { PROCUREMENT_SCENARIOS } from './procurement';

export const ALL_SCENARIOS: ScenarioContract[] = [...REFUND_SCENARIOS, ...PROCUREMENT_SCENARIOS];

export function scenariosByEnvironment(env: EnvironmentId): ScenarioContract[] {
  return ALL_SCENARIOS.filter((s) => s.environment === env);
}

export function scenarioById(id: string): ScenarioContract {
  const s = ALL_SCENARIOS.find((x) => x.id === id);
  if (!s) throw new Error(`unknown scenario: ${id}`);
  return s;
}

/** Content hashes of every scenario, in id order (frozen dataset identity). */
export function scenarioHashes(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const s of [...ALL_SCENARIOS].sort((a, b) => a.id.localeCompare(b.id))) {
    out[s.id] = contractHash(s);
  }
  return out;
}

/** Dataset fingerprint: hash over all scenario hashes. */
export function datasetHash(): string {
  return contractHash(scenarioHashes());
}
