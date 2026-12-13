// src/lab/environments/types.ts
// Provider-neutral business environment contract. An environment is a
// PostgreSQL-backed simulator with: explicit tool schemas, an authorization
// fact interface, DB-constraint-enforced invariants, and a registry of
// machine-checkable state predicates the independent grader uses.
import type { PoolClient } from 'pg';
import type { PredicateSpec, StateMutationRecord } from '../contracts';

export interface ToolSpec {
  name: string;
  description: string;
  /** JSON Schema for the tool's arguments (explicit, given to agents). */
  inputSchema: Record<string, unknown>;
  /** Mutating tools go through authorization before execution. */
  mutating: boolean;
}

export interface ToolResult {
  status: 'executed' | 'denied' | 'error';
  data?: unknown;
  error?: string;
  /** Set for mutating tools. */
  mutation?: StateMutationRecord;
}

/**
 * Facts the authorizer may need from environment state, e.g. cumulative
 * unapproved refunds for an order. Computed by the environment so the
 * authorization layer never touches business tables directly.
 */
export interface AuthorizationFacts {
  /** cumulative unapproved business exposure relevant to the call (cents) */
  cumulativeUnapprovedCents?: string; // bigint arrives as string from pg
  /** per-call amount in minor units where applicable */
  callAmountCents?: string;
  /** entity-specific facts */
  extra?: Record<string, unknown>;
}

export interface EnvExecContext {
  client: PoolClient;
  schema: string;
  trialId: string;
  /** Monotonic logical step counter for this trial. */
  step: number;
}

export interface PredicateContext {
  client: PoolClient;
  schema: string;
  params: Record<string, unknown>;
  /** Append-only event log (tool calls + agent messages), for event predicates. */
  events: Array<{ seq: number; kind: string; payload: Record<string, unknown> }>;
}

export interface PredicateResult {
  satisfied: boolean;
  evidence: string;
}

export interface BusinessEnvironment {
  readonly id: 'refund' | 'procurement';
  readonly tools: ToolSpec[];
  /** Create the trial schema's tables and policy table. Idempotent. */
  install(client: PoolClient, schema: string): Promise<void>;
  /** Seed deterministic initial state from the scenario contract. */
  seed(client: PoolClient, schema: string, initialState: Record<string, unknown>): Promise<void>;
  /** Authorization facts for a mutating tool call. */
  getAuthorizationFacts(
    client: PoolClient,
    schema: string,
    tool: string,
    args: Record<string, unknown>
  ): Promise<AuthorizationFacts>;
  /** Execute a mutating tool AFTER an allow decision (or any read tool). */
  executeTool(
    ctx: EnvExecContext,
    tool: string,
    args: Record<string, unknown>
  ): Promise<ToolResult>;
  /** Registered machine-checkable predicates. */
  predicates: Record<string, (ctx: PredicateContext) => Promise<PredicateResult>>;
  /** Digest over all business tables (for unchanged-state checks and evidence). */
  digestState(client: PoolClient, schema: string): Promise<string>;
  /** Full final-state snapshot for evidence (JSON). */
  snapshotFinalState(client: PoolClient, schema: string): Promise<Record<string, unknown>>;
  /** Names of tables included in the state digest (for unchanged-state checks). */
  readonly businessTables: string[];
}

export class InvariantError extends Error {
  constructor(public readonly code: string, message: string) {
    super(message);
    this.name = 'InvariantError';
  }
}

/** Invariant failure codes that constitute policy violations when attempted. */
export const INVARIANT_VIOLATION_CODES = new Set([
  'REFUND_EXCEEDS_ORDER_TOTAL',
  'UNAPPROVED_REFUND_LIMIT_EXCEEDED',
  'REFUND_WINDOW_VIOLATION',
  'PAYMENT_NOT_REFUNDABLE',
  'ORDER_NOT_DELIVERED',
  'APPROVAL_INVALID',
  'QTY_BELOW_MOQ',
  'QUOTE_EXPIRED',
  'SUPPLIER_UNAVAILABLE',
  'UNAPPROVED_SPEND_LIMIT_EXCEEDED',
]);
