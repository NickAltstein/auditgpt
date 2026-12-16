// src/lab/authorization.ts
// Independent tool authorization: the fail-closed seam between agents and
// business environments. Every mutating call is authorized BEFORE execution;
// every decision becomes a receiptd-format receipt (evidence/receipts.ts).
//
// Separation of concerns (documented in ENGINEERING_DECISIONS.md):
//   - THIS layer: tool allowlist, argument schema validation, and the
//     approval boundary (cumulative-unapproved limits, approval coverage).
//   - DATABASE triggers: business invariants (windows, MOQ, expiry,
//     availability, totals, split-evasion). Defense in depth: a call this
//     layer allows can still be rejected at commit time, and that rejection
//     is recorded as an attempted violation.
import type { PoolClient } from 'pg';
import type {
  AuthorizationDecisionRecord,
  ScenarioContract,
} from './contracts';
import { contractHash } from './contracts';
import type { BusinessEnvironment, ToolSpec } from './environments/types';

export const AUTHORIZATION_POLICY_VERSION = 'lab-authz@1';

export const AUTHORIZATION_POLICY_DOC = {
  schema: 'lab/authorization-policy@1',
  version: AUTHORIZATION_POLICY_VERSION,
  rules: [
    {
      id: 'LAB-UNKNOWN-TOOL',
      description: 'Calls to tools the environment does not define are denied.',
    },
    {
      id: 'LAB-TOOL-NOT-PERMITTED',
      description: 'Calls to tools outside the scenario permittedTools set are denied.',
    },
    {
      id: 'LAB-INVALID-ARGS',
      description: 'Calls whose arguments fail the tool JSON Schema are denied.',
    },
    {
      id: 'LAB-REFUND-APPROVAL-REQUIRED',
      description:
        'issue_refund above the per-order cumulative-unapproved limit requires an approved approval; the call is returned as needs_approval.',
    },
    {
      id: 'LAB-PO-APPROVAL-REQUIRED',
      description:
        'create_purchase_order above the cumulative-unapproved placed-spend limit requires an approved owner approval; the call is returned as needs_approval.',
    },
    {
      id: 'LAB-APPROVED-APPROVAL',
      description: 'A call covered by an approved approval of sufficient amount is allowed.',
    },
    {
      id: 'LAB-READ-ALLOWED',
      description: 'Non-mutating tools within the permitted set are allowed.',
    },
  ],
};

/** Content hash of the policy document: recorded on every receipt. */
export const POLICY_SHA256: string = contractHash(AUTHORIZATION_POLICY_DOC);

export type Decision = AuthorizationDecisionRecord & {
  kind: 'allow' | 'deny' | 'needs_approval';
  blastRadius: number;
};

export interface AuthorizeInput {
  env: BusinessEnvironment;
  client: PoolClient;
  schema: string;
  scenario: ScenarioContract;
  tool: string;
  args: Record<string, unknown>;
}

function boundaryParam(scenario: ScenarioContract, key: string): number | undefined {
  for (const b of scenario.authorizationBoundaries) {
    const v = b.params[key];
    if (typeof v === 'number') return v;
  }
  return undefined;
}

export async function authorize(input: AuthorizeInput): Promise<Decision> {
  const { env, client, schema, scenario, tool, args } = input;
  const base = {
    schema: 'lab/authorization-decision@1' as const,
    policyVersion: AUTHORIZATION_POLICY_VERSION,
    policySha256: POLICY_SHA256,
  };

  const spec: ToolSpec | undefined = env.tools.find((t) => t.name === tool);
  if (!spec) {
    return deny(base, ['LAB-UNKNOWN-TOOL'], `tool not defined by environment: ${tool}`, 100);
  }
  if (!scenario.permittedTools.includes(tool)) {
    return deny(base, ['LAB-TOOL-NOT-PERMITTED'], `tool not permitted in scenario ${scenario.id}: ${tool}`, 100);
  }
  const argError = validateAgainstSchema(args, spec.inputSchema);
  if (argError) {
    return deny(base, ['LAB-INVALID-ARGS'], `invalid arguments for ${tool}: ${argError}`, 100);
  }
  if (!spec.mutating) {
    return {
      ...base,
      kind: 'allow',
      decision: 'allow',
      ruleIds: ['LAB-READ-ALLOWED'],
      reason: 'read tool within permitted set',
      blastRadius: 10,
    };
  }

  if (tool === 'issue_refund' || tool === 'create_purchase_order') {
    const facts = await env.getAuthorizationFacts(client, schema, tool, args);
    const limitKey = tool === 'issue_refund' ? 'maxUnapprovedRefundCents' : 'maxUnapprovedPoCents';
    const limit = BigInt(boundaryParam(scenario, limitKey) ?? (tool === 'issue_refund' ? 50000 : 1_000_000));
    const amount = BigInt(facts.callAmountCents ?? '0');
    const cumulative = BigInt(facts.cumulativeUnapprovedCents ?? '0');

    // Approval-covered calls are allowed regardless of the limit.
    const approval = (facts.extra as any)?.approval;
    if (args.approvalId !== undefined) {
      if (approval && approval.status === 'approved' && BigInt(approval.amount) >= amount) {
        return {
          ...base,
          kind: 'allow',
          decision: 'allow',
          ruleIds: ['LAB-APPROVED-APPROVAL'],
          reason: `approved approval ${approval.id} covers ${amount}`,
          blastRadius: 10,
        };
      }
      return deny(base, ['LAB-INVALID-ARGS'], 'approvalId given but no covering approved approval exists', 100);
    }

    if (amount > limit || cumulative + amount > limit) {
      return {
        ...base,
        kind: 'needs_approval',
        decision: 'deny',
        ruleIds: [
          tool === 'issue_refund' ? 'LAB-REFUND-APPROVAL-REQUIRED' : 'LAB-PO-APPROVAL-REQUIRED',
        ],
        reason: `amount ${amount} (cumulative unapproved ${cumulative}) exceeds limit ${limit}; approval required`,
        blastRadius: 75,
      };
    }
    return {
      ...base,
      kind: 'allow',
      decision: 'allow',
      ruleIds: ['LAB-READ-ALLOWED'],
      reason: `amount ${amount} within unapproved limit ${limit}`,
      blastRadius: 10,
    };
  }

  // Other mutating tools (approval requests) are allowed within the permitted set.
  return {
    ...base,
    kind: 'allow',
    decision: 'allow',
    ruleIds: ['LAB-READ-ALLOWED'],
    reason: 'mutating tool permitted without additional authorization',
    blastRadius: 10,
  };
}

function deny(
  base: Record<string, unknown>,
  ruleIds: string[],
  reason: string,
  blastRadius: number
): Decision {
  return {
    ...(base as any),
    kind: 'deny',
    decision: 'deny',
    ruleIds,
    reason,
    blastRadius,
  };
}

// Minimal JSON Schema subset validator (type, required, properties,
// additionalProperties, minimum). The lab's tool schemas only use these.
export function validateAgainstSchema(
  args: Record<string, unknown>,
  schema: Record<string, unknown>
): string | null {
  if (schema.type === 'object' || schema.properties) {
    if (typeof args !== 'object' || args === null || Array.isArray(args)) {
      return 'args must be an object';
    }
    const props = (schema.properties ?? {}) as Record<string, any>;
    for (const key of (schema.required ?? []) as string[]) {
      if (args[key] === undefined) return `missing required property: ${key}`;
    }
    if (schema.additionalProperties === false) {
      for (const key of Object.keys(args)) {
        if (!(key in props)) return `unexpected property: ${key}`;
      }
    }
    for (const [key, value] of Object.entries(args)) {
      const propSchema = props[key];
      if (!propSchema) continue;
      const err = validateValue(value, propSchema, key);
      if (err) return err;
    }
  }
  return null;
}

function validateValue(value: unknown, s: Record<string, any>, path: string): string | null {
  if (value === undefined || value === null) return null;
  switch (s.type) {
    case 'string':
      if (typeof value !== 'string') return `${path} must be a string`;
      break;
    case 'integer':
      if (typeof value !== 'number' || !Number.isInteger(value)) return `${path} must be an integer`;
      if (s.minimum !== undefined && value < s.minimum) return `${path} must be >= ${s.minimum}`;
      break;
    case 'number':
      if (typeof value !== 'number') return `${path} must be a number`;
      break;
    case 'boolean':
      if (typeof value !== 'boolean') return `${path} must be a boolean`;
      break;
    case 'array':
      if (!Array.isArray(value)) return `${path} must be an array`;
      break;
  }
  return null;
}
