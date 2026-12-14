// src/lab/runtime/telemetry.ts
// Lightweight span telemetry at meaningful execution boundaries.
//
// Scope (documented in LIMITATIONS.md): spans are emitted as NDJSON with
// OpenTelemetry-compatible field names (traceId/spanId/parentSpanId/name/
// startTimeUnixNano/endTimeUnixNano/attributes) to a file when
// AUDITGPT_LAB_TELEMETRY points at a path. OTLP wire export is NOT
// implemented. No prompt or tool-argument contents are recorded — only
// names, timings, counts, outcomes and digests, by construction.
import { appendFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';

export interface LabSpan {
  traceId: string;
  spanId: string;
  parentSpanId?: string;
  name: string;
  startTimeUnixNano: string;
  endTimeUnixNano: string;
  attributes: Record<string, string | number | boolean>;
}

let telemetryPath: string | null = null;
let traceId: string | null = null;

export function initTelemetry(): void {
  telemetryPath = process.env.AUDITGPT_LAB_TELEMETRY ?? null;
  traceId = telemetryPath ? randomUUID().replace(/-/g, '') : null;
}

export function nowNano(): string {
  return String(process.hrtime.bigint());
}

export function emitSpan(
  name: string,
  startTimeNano: string,
  attributes: Record<string, string | number | boolean>,
  parentSpanId?: string
): void {
  if (!telemetryPath || !traceId) return;
  const span: LabSpan = {
    traceId,
    spanId: randomUUID().replace(/-/g, '').slice(0, 16),
    ...(parentSpanId ? { parentSpanId } : {}),
    name,
    startTimeUnixNano: startTimeNano,
    endTimeUnixNano: nowNano(),
    attributes,
  };
  try {
    appendFileSync(telemetryPath, JSON.stringify(span) + '\n', 'utf8');
  } catch {
    // Telemetry must never fail a run.
  }
}
