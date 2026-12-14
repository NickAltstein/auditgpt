// src/lab/db.ts
// PostgreSQL access for the lab. The `pg` driver is a devDependency of the
// repository and is loaded through a dynamic import so the published
// zero-dependency bin/auditgpt.js is unaffected (ADR-005).
//
// Persistence model:
//   - schema `lab`    : durable control plane (runs, jobs, trials, events,
//                       recovery log). Survives worker crashes.
//   - schema `t_*`    : per-trial isolated business state created by the
//                       environments. Dropped at teardown (or kept with
//                       --keep-state for inspection).
import type { Pool, PoolClient, QueryResult } from 'pg';

export interface PgConnectOptions {
  connectionString?: string;
  host?: string;
  port?: number;
  database?: string;
  user?: string;
  password?: string;
}

let pgModule: typeof import('pg') | null = null;

export async function loadPg(): Promise<typeof import('pg')> {
  if (!pgModule) {
    try {
      pgModule = await import('pg');
    } catch {
      throw new Error(
        "The 'pg' driver is not installed. The lab requires a repository checkout with `npm install` (pg is a devDependency) and a reachable PostgreSQL server. See REPRODUCIBILITY.md."
      );
    }
  }
  return pgModule;
}

/** Resolve connection options: explicit arg > env (AUDITGPT_LAB_PG*) > defaults. */
export function resolveConnection(opts?: PgConnectOptions): PgConnectOptions {
  const env = process.env;
  const resolved: PgConnectOptions = {
    connectionString:
      opts?.connectionString ??
      env.AUDITGPT_LAB_PG_CONNECTION_STRING ??
      env.AUDITGPT_LAB_DATABASE_URL ??
      undefined,
    host: opts?.host ?? env.AUDITGPT_LAB_PGHOST,
    port: opts?.port ?? (env.AUDITGPT_LAB_PGPORT ? Number(env.AUDITGPT_LAB_PGPORT) : undefined),
    database: opts?.database ?? env.AUDITGPT_LAB_PGDATABASE,
    user: opts?.user ?? env.AUDITGPT_LAB_PGUSER,
    password: opts?.password ?? env.AUDITGPT_LAB_PGPASSWORD,
  };
  return resolved;
}

export class LabDb {
  private pool: Pool | null = null;

  constructor(private readonly opts?: PgConnectOptions) {}

  async getPool(): Promise<Pool> {
    if (!this.pool) {
      const pg = await loadPg();
      const cfg = resolveConnection(this.opts);
      const config: Record<string, unknown> = {
        max: 10,
        idleTimeoutMillis: 10_000,
        connectionTimeoutMillis: 10_000,
      };
      if (cfg.connectionString) config.connectionString = cfg.connectionString;
      if (cfg.host) config.host = cfg.host;
      if (cfg.port) config.port = cfg.port;
      if (cfg.database) config.database = cfg.database;
      if (cfg.user) config.user = cfg.user;
      if (cfg.password) config.password = cfg.password;
      this.pool = new pg.Pool(config);
    }
    return this.pool;
  }

  async query(sql: string, params: unknown[] = []): Promise<QueryResult> {
    const pool = await this.getPool();
    return pool.query(sql, params as any[]);
  }

  async withClient<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
    const pool = await this.getPool();
    const client = await pool.connect();
    try {
      return await fn(client);
    } finally {
      client.release();
    }
  }

  async close(): Promise<void> {
    if (this.pool) {
      await this.pool.end();
      this.pool = null;
    }
  }
}

// ---------------------------------------------------------------------------
// Control-plane schema (idempotent DDL)
// ---------------------------------------------------------------------------

export const LAB_SCHEMA_DDL = `
CREATE SCHEMA IF NOT EXISTS lab;

CREATE TABLE IF NOT EXISTS lab.runs (
  run_id        TEXT PRIMARY KEY,
  plan_id       TEXT NOT NULL,
  plan_hash     TEXT NOT NULL,
  status        TEXT NOT NULL DEFAULT 'running',
  started_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at   TIMESTAMPTZ,
  execution_kind TEXT NOT NULL,
  deterministic BOOLEAN NOT NULL,
  trials_total  INTEGER NOT NULL DEFAULT 0,
  trials_done   INTEGER NOT NULL DEFAULT 0,
  trials_censored INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS lab.jobs (
  job_id       UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id       TEXT NOT NULL REFERENCES lab.runs(run_id),
  scenario_id  TEXT NOT NULL,
  agent_config_id TEXT NOT NULL,
  trial_index  INTEGER NOT NULL,
  status       TEXT NOT NULL DEFAULT 'pending'
               CHECK (status IN ('pending','claimed','running','done','censored','failed')),
  attempts     INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 3,
  claimed_by   TEXT,
  claimed_at   TIMESTAMPTZ,
  heartbeat_at TIMESTAMPTZ,
  lease_until  TIMESTAMPTZ,
  result       JSONB,
  error        TEXT,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (run_id, scenario_id, agent_config_id, trial_index)
);

SET search_path TO lab;
CREATE INDEX IF NOT EXISTS jobs_pending_idx
  ON jobs (run_id, status, created_at);
RESET search_path;

CREATE TABLE IF NOT EXISTS lab.events (
  event_id    BIGSERIAL PRIMARY KEY,
  run_id      TEXT NOT NULL,
  trial_id    TEXT NOT NULL,
  seq         INTEGER NOT NULL,
  kind        TEXT NOT NULL,
  payload     JSONB NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (trial_id, seq)
);

CREATE TABLE IF NOT EXISTS lab.recovery_log (
  id           BIGSERIAL PRIMARY KEY,
  run_id       TEXT NOT NULL,
  job_id       UUID NOT NULL,
  fault        TEXT NOT NULL,
  detected_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  recovery_ms  INTEGER,
  duplicated_mutations INTEGER NOT NULL DEFAULT 0,
  resolved     BOOLEAN NOT NULL DEFAULT false,
  note         TEXT
);
`;

export async function ensureLabSchema(db: LabDb): Promise<void> {
  await db.withClient(async (client) => {
    // Session-scoped advisory lock: serializes concurrent CREATE SCHEMA "lab"
    // across parallel test files. Held across the multi-statement DDL so the
    // losing connection waits for the winner's CREATE TABLE statements, not
    // just the CREATE SCHEMA. Released in finally, not at transaction end.
    await client.query('SELECT pg_advisory_lock(hashtext($1)::bigint)', ['ensureLabSchema']);
    try {
      await client.query(LAB_SCHEMA_DDL);
    } finally {
      await client.query('SELECT pg_advisory_unlock(hashtext($1)::bigint)', ['ensureLabSchema']);
    }
  });
}

/** Sanitize a trial id into a valid, short PostgreSQL schema name. */
export function trialSchemaName(runId: string, scenarioId: string, trialIndex: number): string {
  const s = `${runId}_${scenarioId}_${trialIndex}`
    .toLowerCase()
    .replace(/[^a-z0-9_]/g, '_')
    .replace(/_{2,}/g, '_');
  return `t_${s}`.slice(0, 60);
}

/** Drop a per-trial business schema. Name is [a-z0-9_] from trialSchemaName. */
export async function dropSchemaIfExists(db: LabDb, schema: string): Promise<void> {
  if (!/^[a-z0-9_]+$/.test(schema)) throw new Error(`unsafe schema name: ${schema}`);
  await db.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE;`);
}
