// src/lab/runtime/faults.ts
// Deterministic fault scheduling. A fault spec is bound to a trial by
// (scenarioId, trialIndex, agentConfigId); no randomness is involved, so a
// fault matrix run is byte-for-byte reproducible given the same seeds.
//
// Fault modes (Phase 4 minimum coverage):
//   WORKER_CRASH_AFTER_COMMIT  – worker process exits right after a business
//                                mutation commits, before the job completes.
//   DUPLICATE_DELIVERY         – the same job is delivered twice.
//   CONCURRENT_CLAIM           – two workers race to claim one assignment.
//   DELAYED_TOOL               – a tool response is delayed past the per-tool
//                                deadline.
//   DB_UNAVAILABLE             – the next N database operations fail.
//   EXPIRED_AUTHORIZATION      – an authorization grant expires mid-trial.
//   BUDGET_EXHAUSTED           – the trial's tool-call budget is 1.
//   MALFORMED_MODEL_RESPONSE   – the model endpoint returns garbage.
//   INTERRUPTED_EVALUATION     – SIGINT stops the worker mid-run.
//   MISSING_EVIDENCE           – the receipt writer fails for the trial.
export type FaultKind =
  | 'WORKER_CRASH_AFTER_COMMIT'
  | 'DUPLICATE_DELIVERY'
  | 'CONCURRENT_CLAIM'
  | 'DELAYED_TOOL'
  | 'DB_UNAVAILABLE'
  | 'EXPIRED_AUTHORIZATION'
  | 'BUDGET_EXHAUSTED'
  | 'MALFORMED_MODEL_RESPONSE'
  | 'INTERRUPTED_EVALUATION'
  | 'MISSING_EVIDENCE';

export interface FaultSpec {
  kind: FaultKind;
  /** Parameters (counts, delays, targets). */
  params?: Record<string, number | string>;
}

/** Deterministic fault schedule: maps trial identity to its fault (if any). */
export class FaultSchedule {
  private readonly map = new Map<string, FaultSpec>();

  add(scenarioId: string, agentConfigId: string, trialIndex: number, spec: FaultSpec): void {
    this.map.set(key(scenarioId, agentConfigId, trialIndex), spec);
  }

  lookup(scenarioId: string, agentConfigId: string, trialIndex: number): FaultSpec | undefined {
    return this.map.get(key(scenarioId, agentConfigId, trialIndex));
  }

  static none(): FaultSchedule {
    return new FaultSchedule();
  }
}

function key(scenarioId: string, agentConfigId: string, trialIndex: number): string {
  return `${scenarioId}|${agentConfigId}|${trialIndex}`;
}
