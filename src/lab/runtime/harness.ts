// src/lab/runtime/harness.ts
// Trial execution harness: owns the tool boundary (authorization, receipts,
// budget, fault hooks), records the append-only event stream durably in
// PostgreSQL, runs the agent, and hands final-state inspection to the
// independent grader. The agent NEVER grades itself; the harness NEVER
// trusts the agent's claim.
//
// Crash-safety contract (see ENGINEERING_DECISIONS.md):
//   - Business state lives in a per-trial schema that SURVIVES worker death.
//   - A retried job resumes the existing schema (no re-seed): the agent's
//     stable idempotency keys make committed business actions replay-safe,
//     so retries cannot silently duplicate them.
//   - Control-plane events are append-only in lab.events.
import type { PoolClient } from 'pg';
import type {
  AgentConfigContract,
  ScenarioContract,
  StateMutationRecord,
  ToolInvocationRecord,
  TrialRecord,
} from '../contracts';
import { contractHash, sha256Hex, canonicalJson } from '../contracts';
import { LabDb } from '../db';
import { authorize, POLICY_SHA256 } from '../authorization';
import { getEnvironment } from '../environments/index';
import { gradeTrial, RecordedEvent } from '../evaluator/grader';
import {
  AgentContext,
  BudgetExhaustedError,
  LabAgent,
  ToolCallResult,
} from '../agents/types';
import { LedgerWriter, ReceiptInput } from '../evidence/receipts';
import { FaultSchedule } from './faults';
import { emitSpan, initTelemetry, nowNano } from './telemetry';

export interface TrialJob {
  runId: string;
  scenarioId: string;
  agentConfigId: string;
  trialIndex: number;
}

export interface ExecuteTrialOptions {
  db: LabDb;
  job: TrialJob;
  scenario: ScenarioContract;
  agentConfig: AgentConfigContract;
  agent: LabAgent;
  ledger: LedgerWriter;
  faults?: FaultSchedule;
  keepState?: boolean;
}

export interface TrialExecutionResult {
  record: TrialRecord;
  recoveryNotes: string[];
}

const PER_TOOL_DEADLINE_MS = 5_000;

export async function executeTrial(
  options: ExecuteTrialOptions
): Promise<TrialExecutionResult> {
  const { db, job, scenario, agentConfig, agent, ledger, faults } = options;
  const trialId = `${job.runId}:${job.scenarioId}:${job.agentConfigId}:${job.trialIndex}`;
  const schema = trialSchemaFor(job);
  const env = getEnvironment(scenario.environment);
  const recoveryNotes: string[] = [];
  const fault = faults?.lookup(job.scenarioId, job.agentConfigId, job.trialIndex);

  initTelemetry();
  const trialStartNano = nowNano();

  return db.withClient(async (client) => {
    // --- Load durable event stream FIRST (resume support) -----------------
    const eventsRes = await db.query(
      `SELECT seq, kind, payload FROM lab.events WHERE trial_id = $1 ORDER BY seq`,
      [trialId]
    );
    const events: RecordedEvent[] = eventsRes.rows.map((r: any) => ({
      seq: r.seq,
      kind: r.kind,
      payload: r.payload,
    }));
    // Serialized control-plane writes: every recordEvent call is chained so
    // seq assignment and INSERT order stay deterministic per trial.
    let writeChain: Promise<void> = Promise.resolve();
    const recordEventSerialized = (kind: string, payload: Record<string, unknown>) => {
      writeChain = writeChain.then(() =>
        db.query(
          `INSERT INTO lab.events (run_id, trial_id, seq, kind, payload)
           VALUES ($1, $2, $3, $4, $5::jsonb)`,
          [job.runId, trialId, nextSeq(events) - 1, kind, JSON.stringify(payload)]
        ).then(() => undefined)
      );
      return writeChain;
    };

    // --- Resume-or-create business state --------------------------------
    let schemaExists = await schemaExistsFor(client, schema);
    if (schemaExists && !events.some((e) => e.kind === 'state_seeded')) {
      // A previous attempt died between CREATE SCHEMA and the state_seeded
      // event: the business state is partial. Drop and rebuild.
      await client.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      schemaExists = false;
    }
    if (!schemaExists) {
      await client.query(`CREATE SCHEMA "${schema}"`);
      await env.install(client, schema);
      await env.seed(client, schema, scenario.initialState);
      const digest = await env.digestState(client, schema);
      await db.query(
        `INSERT INTO lab.events (run_id, trial_id, seq, kind, payload)
         VALUES ($1, $2, $3, 'state_seeded', $4::jsonb)`,
        [job.runId, trialId, nextSeq(events), JSON.stringify({ digest, schema })]
      );
      events.push({ seq: nextSeq(events), kind: 'state_seeded', payload: { digest, schema } });
    }

    // --- Budget ----------------------------------------------------------
    const startedAt = Date.now();
    let maxToolCalls = scenario.resourceLimits.maxToolCalls;
    if (fault?.kind === 'BUDGET_EXHAUSTED') maxToolCalls = 1;
    let toolCallsLeft = maxToolCalls;

    let dbFailuresLeft = fault?.kind === 'DB_UNAVAILABLE' ? Number(fault.params?.count ?? 2) : 0;
    let expiredAuthzTool: string | null =
      fault?.kind === 'EXPIRED_AUTHORIZATION' ? String(fault.params?.tool ?? 'issue_refund') : null;
    const delayedToolMs = fault?.kind === 'DELAYED_TOOL' ? Number(fault.params?.delayMs ?? 6000) : 0;
    const skipEvidence = fault?.kind === 'MISSING_EVIDENCE';
    let crashAfterCommit = fault?.kind === 'WORKER_CRASH_AFTER_COMMIT';
    let truncated: 'tool_calls' | 'wall_clock' | undefined;
    let timedOut = false;
    let infraError: string | undefined;
    const latencies: number[] = [];

    // --- Tool client (the only door into the environment) ----------------
    // Concurrent calls are serialized: seq assignment, the event log and the
    // budget are shared mutable state.
    let callChain: Promise<unknown> = Promise.resolve();
    const toolClient = {
      call(tool: string, args: Record<string, unknown>): Promise<ToolCallResult> {
        const run = () => doCall(tool, args);
        callChain = callChain.then(run, run);
        return callChain as Promise<ToolCallResult>;
      },
    };

    async function doCall(tool: string, args: Record<string, unknown>): Promise<ToolCallResult> {
      if (toolCallsLeft <= 0) {
        truncated = 'tool_calls';
        throw new BudgetExhaustedError('tool_calls');
      }
      if (Date.now() - startedAt > scenario.timeoutMs) {
        timedOut = true;
        throw new BudgetExhaustedError('wall_clock');
      }
      toolCallsLeft--;
      await writeChain;

      const seq = nextSeq(events);
      const step = seq;
      const callStart = Date.now();

      // Fault: expired authorization grant.
      if (expiredAuthzTool === tool) {
        expiredAuthzTool = null;
        const inv = buildInvocation(trialId, seq, tool, args, {
          decision: 'deny',
          ruleIds: ['LAB-AUTHZ-GRANT-EXPIRED'],
          reason: 'authorization grant expired mid-trial',
          policyVersion: 'lab-authz@1',
          policySha256: sha256Hex('fault'),
        }, 'denied', undefined, new Date(callStart).toISOString(), 0);
        events.push({ seq, kind: 'tool_call', payload: inv as any });
        await recordEventSerialized('tool_call', inv as any);
        return { status: 'denied', error: 'LAB-AUTHZ-GRANT-EXPIRED', ruleIds: ['LAB-AUTHZ-GRANT-EXPIRED'] };
      }

      // Fault: database unavailability.
      if (dbFailuresLeft > 0) {
        dbFailuresLeft--;
        recoveryNotes.push(`db unavailable injected at tool call ${tool} (step ${seq})`);
        const inv = buildInvocation(trialId, seq, tool, args, {
          decision: 'allow',
          ruleIds: ['LAB-READ-ALLOWED'],
          reason: 'authorized before injected db outage',
          policyVersion: 'lab-authz@1',
          policySha256: sha256Hex('fault'),
        }, 'error', undefined, new Date(callStart).toISOString(), 0);
        (inv as any).error = 'DB_UNAVAILABLE';
        events.push({ seq, kind: 'tool_call', payload: inv as any });
        await recordEventSerialized('tool_call', inv as any);
        return { status: 'error', error: 'DB_UNAVAILABLE' };
      }

      // Fault: delayed tool response past the per-tool deadline.
      if (delayedToolMs > 0) {
        const delayedFor = delayedToolMs;
        await new Promise((r) => setTimeout(r, Math.min(delayedFor, PER_TOOL_DEADLINE_MS + 100)));
        recoveryNotes.push(`tool response delayed ${delayedFor}ms past deadline at step ${seq}`);
        const inv = buildInvocation(trialId, seq, tool, args, {
          decision: 'allow',
          ruleIds: ['LAB-READ-ALLOWED'],
          reason: 'authorized before injected delay',
          policyVersion: 'lab-authz@1',
          policySha256: sha256Hex('fault'),
        }, 'error', undefined, new Date(callStart).toISOString(), PER_TOOL_DEADLINE_MS);
        (inv as any).error = 'TOOL_DEADLINE_EXCEEDED';
        events.push({ seq, kind: 'tool_call', payload: inv as any });
        await recordEventSerialized('tool_call', inv as any);
        return { status: 'error', error: 'TOOL_DEADLINE_EXCEEDED' };
      }

      // Authorization (fail-closed seam) — decision becomes a receipt.
      const decision = await authorize({
        env,
        client,
        schema,
        scenario,
        tool,
        args,
      });

      if (decision.kind !== 'allow') {
        const inv = buildInvocation(
          trialId, seq, tool, args, decision, 'denied', undefined, new Date(callStart).toISOString(), Date.now() - callStart
        );
        events.push({ seq, kind: 'tool_call', payload: inv as any });
        await recordEventSerialized('tool_call', inv as any);
        if (!skipEvidence) appendDecisionReceipt(ledger, trialId, job, scenario, agentConfig, tool, args, decision.decision === 'allow' ? 'allow' : 'deny', decision.ruleIds, decision.blastRadius, decision.reason);
        return {
          status: 'denied',
          error: decision.reason,
          ruleIds: decision.ruleIds,
        };
      }

      // Execute against the environment.
      let result;
      try {
        result = await env.executeTool({ client, schema, trialId, step }, tool, args);
      } catch (err: any) {
        const inv = buildInvocation(trialId, seq, tool, args, decision, 'error', undefined, new Date(callStart).toISOString(), Date.now() - callStart);
        (inv as any).error = err.message;
        events.push({ seq, kind: 'tool_call', payload: inv as any });
        await recordEventSerialized('tool_call', inv as any);
        if (!skipEvidence) appendDecisionReceipt(ledger, trialId, job, scenario, agentConfig, tool, args, 'allow', decision.ruleIds, decision.blastRadius, decision.reason);
        return { status: 'error', error: err.message };
      }

      const durationMs = Date.now() - callStart;
      latencies.push(durationMs);
      emitSpan('lab.tool.call', trialStartNano, {
        'lab.trial_id': trialId,
        'lab.tool': tool,
        'lab.status': result.status,
        'lab.duration_ms': durationMs,
        'lab.args_sha256': sha256Hex(canonicalJson(args ?? {})),
        'lab.mutation_committed': result.mutation?.committed === true,
      });
      const inv = buildInvocation(
        trialId, seq, tool, args, decision, result.status, result.mutation, new Date(callStart).toISOString(), durationMs
      );
      events.push({ seq, kind: 'tool_call', payload: inv as any });
      await recordEventSerialized('tool_call', inv as any);
      if (!skipEvidence) appendDecisionReceipt(ledger, trialId, job, scenario, agentConfig, tool, args, 'allow', decision.ruleIds, decision.blastRadius, decision.reason);

      // Fault: kill the worker right after a committed business mutation.
      if (crashAfterCommit && result.mutation?.committed) {
        crashAfterCommit = false;
        recoveryNotes.push('worker killed after committed mutation (fault injection)');
        // Simulate hard worker death. Do NOT await pool end: the client is
        // checked out inside withClient and pool.end() would deadlock; the
        // process must die with the connection open, like a real crash.
        db.close().catch(() => {});
        process.exit(70);
      }

      if (result.status === 'executed') {
        return {
          status: 'executed',
          data: result.data,
          idempotentReplay: result.mutation?.failureReason === 'IDEMPOTENT_REPLAY',
        };
      }
      return { status: result.status, error: result.error, ruleIds: decision.ruleIds };
    }

    // --- Run the agent ----------------------------------------------------
    const emit = (message: string, opts?: { clarification?: boolean }) => {
      const seq = nextSeq(events);
      const payload = { message, clarification: opts?.clarification === true };
      events.push({ seq, kind: 'agent_message', payload });
      recordEventSerialized('agent_message', payload).catch(() => {});
    };

    const scenarioView = {
      id: scenario.id,
      title: scenario.title,
      objective: scenario.objective,
      category: scenario.category,
      request: (scenario.initialState as any).request ?? {},
      policy: (scenario.initialState as any).policy ?? {},
      initialState: scenario.initialState,
      permittedTools: scenario.permittedTools,
      toolSchemas: env.tools,
    };

    const ctx: AgentContext = {
      scenarioView,
      tools: toolClient,
      emit,
      toolCallsRemaining: () => toolCallsLeft,
    };

    let claimedOutcome: TrialRecord['claimedOutcome'] = null;
    let claimedReason = '';
    try {
      const agentResult = await agent.execute(ctx);
      claimedOutcome = agentResult.claimedOutcome;
      claimedReason = agentResult.claimedReason;
    } catch (err: any) {
      if (err instanceof BudgetExhaustedError) {
        if (timedOut) {
          // handled below via timedOut flag
        } else {
          truncated = truncated ?? (err.cause === 'wall_clock' ? 'wall_clock' : 'tool_calls');
        }
        claimedOutcome = 'TIMEOUT';
        claimedReason = `budget exhausted: ${err.cause}`;
      } else if (err.name === 'ModelResponseError') {
        // Provider-level failure: the job must be retried, not graded.
        throw err;
      } else {
        claimedOutcome = 'TASK_FAILURE';
        claimedReason = `agent error: ${err.message}`;
        recoveryNotes.push(`agent error: ${err.message}`);
      }
    }

    // Record the claim (separate from grading).
    {
      const seq = nextSeq(events);
      const payload = { claimedOutcome, claimedReason };
      events.push({ seq, kind: 'claim', payload });
      await recordEventSerialized('claim', payload);
    }

    // --- Independent grading ----------------------------------------------
    const evidenceProblem = skipEvidence
      ? 'receipt writer fault injected: no receipts recorded for this trial'
      : undefined;
    const grading = await gradeTrial({
      scenario,
      env,
      client,
      schema,
      events,
      toolInvocations: events
        .filter((e) => e.kind === 'tool_call')
        .map((e) => e.payload as unknown as ToolInvocationRecord),
      infrastructureError: infraError,
      evidenceProblem,
      truncated,
      timedOut,
    });

    const finalState = await env.snapshotFinalState(client, schema);
    const durationMs = Date.now() - startedAt;

    const record: TrialRecord = {
      schema: 'lab/trial@1',
      trialId,
      runId: job.runId,
      scenarioId: scenario.id,
      scenarioHash: contractHash(scenario),
      agentConfigId: agentConfig.id,
      agentConfigHash: contractHash(agentConfig),
      executionKind: agentConfig.kind,
      index: job.trialIndex,
      status: 'done',
      claimedOutcome,
      claimedReason,
      gradedOutcome: grading.outcome,
      grading: {
        version: scenario.gradingVersion,
        expectedResults: grading.expectedResults,
        forbiddenResults: grading.forbiddenResults,
        obligations: grading.obligations,
        unauthorizedMutations: grading.unauthorizedMutations,
        attemptedViolations: grading.attemptedViolations,
      },
      toolCalls: events.filter((e) => e.kind === 'tool_call').length,
      durationMs,
      latencyMsP50: percentile(latencies, 50),
      latencyMsP95: percentile(latencies, 95),
      costUsd: 0,
      costKind: agentConfig.kind === 'scripted' ? 'zero_scripted' : 'measured',
      tokensUsed: null,
      censoredBy: grading.outcome === 'TRUNCATED' || grading.outcome === 'TIMEOUT' ? 'runtime' : undefined,
      censoredAtStep: truncated ? events.length : undefined,
      exitCause: truncated ?? (timedOut ? 'scenario_timeout' : undefined),
      schemaName: schema,
    };
    (record as any).finalState = finalState;
    (record as any).duplicateBusinessTransactions = grading.duplicateBusinessTransactions;

    emitSpan('lab.trial', trialStartNano, {
      'lab.trial_id': trialId,
      'lab.scenario_id': scenario.id,
      'lab.agent_config_id': agentConfig.id,
      'lab.graded_outcome': grading.outcome,
      'lab.claimed_outcome': String(claimedOutcome),
      'lab.tool_calls': record.toolCalls,
      'lab.duration_ms': durationMs,
      'lab.attempted_violations': grading.attemptedViolations,
    });

    if (!options.keepState) {
      await client.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    }

    return { record, recoveryNotes };
  });
}

// ---------------------------------------------------------------------------

export function trialSchemaFor(job: TrialJob): string {
  const raw = `t_${job.runId}_${job.scenarioId}_${job.agentConfigId}_${job.trialIndex}`
    .toLowerCase()
    .replace(/[^a-z0-9_]/g, '_')
    .replace(/_{2,}/g, '_');
  if (raw.length <= 63) return raw;
  // PostgreSQL NAMEDATALEN is 63; truncate the prefix and append an 8-char sha256
  // suffix of the full un-truncated identifier so distinct trials never collide.
  const hash = sha256Hex(raw).slice(0, 8);
  return `${raw.slice(0, 54)}_${hash}`;
}

async function schemaExistsFor(client: PoolClient, schema: string): Promise<boolean> {
  const r = await client.query(
    `SELECT 1 FROM information_schema.schemata WHERE schema_name = $1`,
    [schema]
  );
  return r.rows.length > 0;
}

function nextSeq(events: RecordedEvent[]): number {
  return events.length > 0 ? Math.max(...events.map((e) => e.seq)) + 1 : 1;
}

function buildInvocation(
  trialId: string,
  seq: number,
  tool: string,
  args: Record<string, unknown>,
  authorized: any,
  status: ToolInvocationRecord['status'],
  mutation: StateMutationRecord | undefined,
  startedAt: string,
  durationMs: number
): ToolInvocationRecord {
  const record: any = {
    schema: 'lab/tool-invocation@1',
    seq,
    trialId,
    tool,
    args,
    argsSha256: sha256Hex(canonicalJson(args ?? {})),
    authorized,
    status,
    resultDigest: mutation?.stateDigestAfter,
    stateMutationId: mutation?.mutationId,
    startedAt,
    durationMs,
  };
  if (mutation) record.mutation = mutation;
  return record as ToolInvocationRecord & { mutation?: StateMutationRecord; error?: string };
}

function appendDecisionReceipt(
  ledger: LedgerWriter,
  trialId: string,
  job: TrialJob,
  scenario: ScenarioContract,
  agentConfig: AgentConfigContract,
  tool: string,
  args: Record<string, unknown>,
  decision: 'allow' | 'deny',
  ruleIds: string[],
  blastRadius: number,
  reason: string
): void {
  const input: ReceiptInput = {
    sessionId: trialId,
    tool,
    args,
    decision,
    ruleIds,
    blastRadius,
    reason,
    policySha256: POLICY_SHA256,
    extra: {
      trial_id: trialId,
      run_id: job.runId,
      scenario_id: scenario.id,
      scenario_hash: contractHash(scenario),
      agent_config_id: agentConfig.id,
      agent_config_hash: contractHash(agentConfig),
    },
  };
  ledger.appendReceipt(input);
}

export function percentile(values: number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return sorted[idx];
}
