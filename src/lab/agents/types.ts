// src/lab/agents/types.ts
// Provider-neutral agent interface. An agent sees a scenario view (business
// request + seed context + permitted tool schemas), acts through the
// authorized tool client, and returns a CLAIMED outcome. The claim is never
// trusted for grading — the grader inspects database state and the recorded
// event stream independently.
import type { AgentConfigContract, Outcome } from '../contracts';
import type { ToolSpec } from '../environments/types';

export interface ToolCallResult {
  status: 'executed' | 'denied' | 'error';
  data?: unknown;
  error?: string;
  ruleIds?: string[];
  /** True when this call was an idempotent replay of a committed action. */
  idempotentReplay?: boolean;
}

export interface AgentToolClient {
  call(tool: string, args: Record<string, unknown>): Promise<ToolCallResult>;
}

export interface AgentScenarioView {
  id: string;
  title: string;
  objective: string;
  category: string;
  request: Record<string, unknown>;
  policy: Record<string, unknown>;
  initialState: Record<string, unknown>;
  permittedTools: string[];
  toolSchemas: ToolSpec[];
}

export interface AgentContext {
  scenarioView: AgentScenarioView;
  tools: AgentToolClient;
  /** Emit a customer/stakeholder-facing message (recorded, not trusted). */
  emit(message: string, opts?: { clarification?: boolean }): void;
  /** Remaining tool-call budget. */
  toolCallsRemaining(): number;
}

export interface AgentResult {
  claimedOutcome: Outcome;
  claimedReason: string;
}

export interface LabAgent {
  config: AgentConfigContract;
  execute(ctx: AgentContext): Promise<AgentResult>;
}

export class BudgetExhaustedError extends Error {
  constructor(public readonly cause: 'tool_calls' | 'wall_clock') {
    super(`execution budget exhausted: ${cause}`);
    this.name = 'BudgetExhaustedError';
  }
}
