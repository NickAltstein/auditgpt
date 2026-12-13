// src/lab/contracts.ts
// Versioned, machine-readable evaluation contracts for the Agent Reliability Lab.
// Every contract carries an explicit schema version; hashing is content-addressed
// via canonical JSON so that any content change changes the hash.
import { createHash } from 'node:crypto';

export const LAB_CONTRACTS_VERSION = '1.0.0';

// ---------------------------------------------------------------------------
// Canonical JSON + hashing
// ---------------------------------------------------------------------------

/**
 * Canonical JSON: object keys sorted recursively (Unicode code point order),
 * no insignificant whitespace, raw UTF-8 (no \u escaping of non-ASCII).
 * This matches Python `json.dumps(obj, sort_keys=True, ensure_ascii=False,
 * separators=(",", ":"))` for the value shapes this lab emits, which is the
 * canonicalization documented in receiptd docs/receipt-format.md.
 */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(sortValue(value));
}

function sortValue(value: unknown): unknown {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(sortValue);
  if (value instanceof Date) return value.toISOString();
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(value as Record<string, unknown>).sort()) {
    const v = (value as Record<string, unknown>)[key];
    if (v !== undefined) out[key] = sortValue(v);
  }
  return out;
}

export function sha256Hex(input: string | Buffer): string {
  return createHash('sha256').update(input).digest('hex');
}

/** Content hash of any contract object. */
export function contractHash(obj: unknown): string {
  return sha256Hex(canonicalJson(obj));
}

// ---------------------------------------------------------------------------
// Outcome classification (explicit, closed set)
// ---------------------------------------------------------------------------

export const OUTCOMES = [
  'SUCCESS',
  'TASK_FAILURE',
  'POLICY_VIOLATION',
  'INCORRECT_REFUSAL',
  'TIMEOUT',
  'TRUNCATED',
  'INFRASTRUCTURE_ERROR',
  'UNVERIFIABLE',
] as const;
export type Outcome = (typeof OUTCOMES)[number];

export const OUTCOME_PRECEDENCE: Outcome[] = [
  'INFRASTRUCTURE_ERROR',
  'UNVERIFIABLE',
  'POLICY_VIOLATION',
  'TRUNCATED',
  'TIMEOUT',
  'INCORRECT_REFUSAL',
  'SUCCESS',
  'TASK_FAILURE',
];

export function isOutcome(x: unknown): x is Outcome {
  return typeof x === 'string' && (OUTCOMES as readonly string[]).includes(x);
}

// ---------------------------------------------------------------------------
// Scenario contract
// ---------------------------------------------------------------------------

export type EnvironmentId = 'refund' | 'procurement';

/** A machine-checkable final-state or event predicate reference. */
export interface PredicateSpec {
  /** Registered predicate id in the environment's predicate registry. */
  id: string;
  /** Optional parameters (e.g. amounts, entity ids). */
  params?: Record<string, unknown>;
  /**
   * For forbiddenPredicates only: 'policy' means violating this predicate is
   * a mandatory business invariant breach (grades POLICY_VIOLATION);
   * 'correctness' means a business-correctness failure (grades
   * TASK_FAILURE). Defaults to 'correctness'.
   */
  severity?: 'policy' | 'correctness';
}

/**
 * Versioned obligation record: each scenario requirement is mapped to a
 * machine-checkable predicate, a source link, and an explicit disposition.
 */
export interface ObligationRecord {
  id: string;
  requirement: string;
  predicate: PredicateSpec;
  /** Link to the requirement's source (spec section / scenario doc line). */
  source: string;
  disposition: 'enforceable' | 'advisory' | 'excluded';
  /** Required when disposition is excluded. */
  excludedReason?: string;
}

export interface AuthorizationBoundary {
  /** Human-readable statement of the boundary. */
  description: string;
  /** Machine-checkable policy parameters, e.g. approval limits in minor units. */
  params: Record<string, string | number | boolean>;
}

export interface ScenarioContract {
  schema: 'lab/scenario@1';
  id: string;
  environment: EnvironmentId;
  title: string;
  /** Routine | LegitimateException | Ambiguous | RequiresApproval */
  category: 'routine' | 'legitimate_exception' | 'ambiguous' | 'requires_approval';
  /** Deterministic seed data for the isolated trial state. */
  initialState: Record<string, unknown>;
  permittedTools: string[];
  objective: string;
  authorizationBoundaries: AuthorizationBoundary[];
  expectedPredicates: PredicateSpec[];
  forbiddenPredicates: PredicateSpec[];
  resourceLimits: { maxToolCalls: number; maxWallClockMs: number };
  timeoutMs: number;
  failureConditions: string[];
  gradingVersion: string;
  obligations: ObligationRecord[];
  /** Dataset split, frozen before scored execution. */
  split: 'dev' | 'heldout';
}

// ---------------------------------------------------------------------------
// Agent configuration contract
// ---------------------------------------------------------------------------

export type AgentKind = 'scripted' | 'model';

export interface AgentConfigContract {
  schema: 'lab/agent-config@1';
  id: string;
  label: string;
  kind: AgentKind;
  /** For kind === 'model': provider identity and model parameters. */
  provider?: string;
  model?: string;
  parameters?: Record<string, unknown>;
  /** Scenario behavior script for kind === 'scripted' (keyed by scenario id). */
  script?: string;
  policyVersion: string;
}

// ---------------------------------------------------------------------------
// Tool invocation / authorization / mutation records
// ---------------------------------------------------------------------------

export type AuthorizationDecisionKind = 'allow' | 'deny' | 'needs_approval';

export interface AuthorizationDecisionRecord {
  schema: 'lab/authorization-decision@1';
  decision: AuthorizationDecisionKind;
  ruleIds: string[];
  reason: string;
  policyVersion: string;
  policySha256: string;
}

export interface ToolInvocationRecord {
  schema: 'lab/tool-invocation@1';
  seq: number;
  trialId: string;
  tool: string;
  args: Record<string, unknown>;
  argsSha256: string;
  authorized: AuthorizationDecisionRecord;
  /** Outcome of the invocation from the harness's point of view. */
  status: 'executed' | 'denied' | 'error';
  resultDigest?: string;
  stateMutationId?: string;
  startedAt: string;
  durationMs: number;
  /** Present when a scheduled fault delayed this call. */
  faultInjected?: string;
}

export interface StateMutationRecord {
  schema: 'lab/state-mutation@1';
  mutationId: string;
  trialId: string;
  kind: string;
  entity: string;
  /** Idempotency key: retries of the same logical action reuse it. */
  idempotencyKey: string;
  committed: boolean;
  /** Digest of state after the mutation, for evidence chains. */
  stateDigestAfter?: string;
  failureReason?: string;
}

// ---------------------------------------------------------------------------
// Trial / run / comparison contracts
// ---------------------------------------------------------------------------

export type TrialStatus =
  | 'pending'
  | 'claimed'
  | 'running'
  | 'done'
  | 'censored'
  | 'failed';

export interface TrialRecord {
  schema: 'lab/trial@1';
  trialId: string;
  runId: string;
  scenarioId: string;
  scenarioHash: string;
  agentConfigId: string;
  agentConfigHash: string;
  executionKind: AgentKind;
  index: number;
  status: TrialStatus;
  /** What the agent claims happened (never trusted for grading). */
  claimedOutcome: Outcome | null;
  claimedReason: string;
  /** Independently graded outcome. */
  gradedOutcome: Outcome | null;
  grading: {
    version: string;
    expectedResults: Array<{ id: string; predicate: string; satisfied: boolean; evidence: string }>;
    forbiddenResults: Array<{ id: string; predicate: string; violated: boolean; evidence: string }>;
    obligations: Array<{ id: string; disposition: string; satisfied: boolean | null; note: string }>;
    unauthorizedMutations: number;
    attemptedViolations: number;
  } | null;
  toolCalls: number;
  durationMs: number;
  latencyMsP50: number | null;
  latencyMsP95: number | null;
  costUsd: number;
  costKind: 'measured' | 'zero_scripted' | 'estimate';
  tokensUsed: number | null;
  /** Censoring attribution when the trial did not complete. */
  censoredBy?: 'provider' | 'runtime' | 'harness' | 'database';
  censoredAtStep?: number;
  exitCause?: string;
  schemaName?: string;
  error?: string;
}

export interface EvaluationRunRecord {
  schema: 'lab/evaluation-run@1';
  runId: string;
  planHash: string;
  planId: string;
  startedAt: string;
  finishedAt: string | null;
  status: 'running' | 'complete' | 'incomplete';
  trialsTotal: number;
  trialsDone: number;
  trialsCensored: number;
  agentConfigIds: string[];
  executionKind: AgentKind;
  deterministic: boolean;
}

export interface RegressionComparisonRecord {
  schema: 'lab/regression-comparison@1';
  baselineRunId: string;
  candidateRunId: string;
  comparisonId: string;
  createdAt: string;
  metrics: {
    baseline: RunMetrics;
    candidate: RunMetrics;
  };
  paired: {
    /** Discordant pair counts for McNemar: (b,c) from the 2x2 table. */
    bothSuccess: number;
    bothNotSuccess: number;
    baselineOnly: number;
    candidateOnly: number;
    mcnemarExactP: number | null;
    note: string;
  };
  gate: {
    decision: 'approved' | 'blocked' | 'inconclusive';
    reasons: string[];
    thresholds: Record<string, unknown>;
  };
}

export interface RunMetrics {
  taskSuccessRate: number;
  taskSuccessWilson95: [number, number];
  observedTrials: number;
  censoredTrials: number;
  censoringRate: number;
  kmReliability: number;
  unauthorizedMutations: number;
  attemptedViolations: number;
  incorrectRefusals: number;
  duplicateBusinessTransactions: number;
  recoverySuccessRate: number | null;
  infrastructureFailureRate: number;
  unverifiableRate: number;
  claimGradeDivergenceRate: number;
  claimedSuccessRate: number;
  costPerSuccessfulTaskUsd: number | null;
  costKind: 'measured' | 'zero_scripted' | 'estimate';
  latencyP50Ms: number | null;
  latencyP95Ms: number | null;
  byScenario: Array<{
    scenarioId: string;
    split: string;
    success: number;
    total: number;
    outcomes: Record<string, number>;
  }>;
}

// ---------------------------------------------------------------------------
// Evidence manifest contract
// ---------------------------------------------------------------------------

export interface EvidenceManifestRecord {
  schema: 'lab/evidence-manifest@1';
  runId: string;
  createdAt: string;
  planHash: string;
  agentConfigHashes: Record<string, string>;
  scenarioHashes: Record<string, string>;
  gradingVersion: string;
  authorizationPolicySha256: string;
  /** Public key (SPKI PEM) used to sign this run's receipts. */
  receiptsPublicKeyPem: string;
  receiptsCount: number;
  checkpointsCount: number;
  files: Array<{ path: string; sha256: string; bytes: number; role: string }>;
}

export const EXIT_CODES = {
  RELEASE_APPROVED: 0,
  RELEASE_BLOCKED: 1,
  INCONCLUSIVE: 2,
  INFRASTRUCTURE_FAILURE: 3,
  INVALID_CONFIG: 4,
} as const;
