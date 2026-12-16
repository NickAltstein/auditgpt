// src/lab/index.ts — public surface of the Agent Reliability Lab.
export * from './contracts';
export { LabDb, ensureLabSchema } from './db';
export { canonicalJson, sha256Hex, contractHash } from './contracts';
export { landedCostCents, divRoundHalfUp, formatUsd } from './money';
export {
  refundEnvironment,
  procurementEnvironment,
  getEnvironment,
} from './environments/index';
export type {
  BusinessEnvironment,
  ToolSpec,
  ToolResult,
  PredicateContext,
  PredicateResult,
} from './environments/types';
export { INVARIANT_VIOLATION_CODES } from './environments/types';
export { ALL_SCENARIOS, scenarioById, scenarioHashes, datasetHash } from './scenarios/index';
export {
  REFERENCE_CONFIG,
  OVEREAGER_CONFIG,
  scriptedAgent,
} from './agents/scripted';
export { ModelAgent, ModelResponseError } from './agents/model';
export type { LabAgent, AgentContext, AgentResult, ToolCallResult } from './agents/types';
export { BudgetExhaustedError } from './agents/types';
export {
  authorize,
  AUTHORIZATION_POLICY_DOC,
  AUTHORIZATION_POLICY_VERSION,
  POLICY_SHA256,
  validateAgainstSchema,
} from './authorization';
export { gradeTrial } from './evaluator/grader';
export type { GradeInput, GradeResult, RecordedEvent } from './evaluator/grader';
export {
  LedgerWriter,
  generateLabSigningKeys,
  keysFromPem,
  verifyLedger,
  merkleRoot,
  crossVerifyWithReceiptd,
  pubkeyIdFromPublic,
} from './evidence/receipts';
export { FaultSchedule } from './runtime/faults';
export type { FaultKind, FaultSpec } from './runtime/faults';
export { executeTrial, trialSchemaFor } from './runtime/harness';
export {
  claimJob,
  completeJob,
  createRun,
  enqueueJobs,
  requeueJob,
  loadTrials,
} from './runtime/jobs';
export { runMatrix } from './runtime/worker';
export { buildEvaluationPlan, planHash } from './runtime/plan';
export {
  wilsonInterval,
  mcnemarExact,
  kaplanMeier,
  computeRunMetrics,
  compareRuns,
  validityRecord,
} from './stats/stats';
export { initTelemetry, emitSpan, nowNano } from './runtime/telemetry';
export { runLabMatrix, SCRIPTED_CONFIGS } from './commands/run';
export { runComparison, loadTrialsFromRunDir } from './commands/compare';
export { verifyRun } from './commands/verify';
export { replayRun } from './commands/replay';
export { generateReport } from './commands/report';
export { runFaultMatrix, startMockModelServer } from './commands/faults';
