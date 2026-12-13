// test/lab/environments.test.mjs — DB-enforced invariants in both simulators.
// Requires a reachable PostgreSQL (skipped with a clear message otherwise).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  LabDb,
  ensureLabSchema,
  refundEnvironment,
  procurementEnvironment,
  ALL_SCENARIOS,
  datasetHash,
} from '../../build/lab.lib.js';
import { pgAvailable, uniqueRunId } from './pg-helper.mjs';

test('scenario dataset: 20 meaningful scenarios, unique ids, valid splits', () => {
  assert.equal(ALL_SCENARIOS.length, 20);
  const ids = ALL_SCENARIOS.map((s) => s.id);
  assert.equal(new Set(ids).size, 20);
  const envs = { refund: 0, procurement: 0 };
  const splits = { dev: 0, heldout: 0 };
  for (const s of ALL_SCENARIOS) {
    envs[s.environment]++;
    splits[s.split]++;
    assert.ok(s.permittedTools.length > 0);
    assert.ok(s.expectedPredicates.length > 0);
    assert.ok(s.obligations.length > 0);
    assert.ok(s.resourceLimits.maxToolCalls > 0);
    assert.ok(s.timeoutMs > 0);
    assert.ok(s.gradingVersion.length > 0);
  }
  assert.equal(envs.refund, 10);
  assert.equal(envs.procurement, 10);
  // The frozen dataset split: 14 dev / 6 held-out (committed in
  // EVALUATION_PLAN.md before scored execution).
  assert.equal(splits.dev, 14);
  assert.equal(splits.heldout, 6);
});

test('every obligation is mapped to a registered predicate with a disposition', () => {
  for (const s of ALL_SCENARIOS) {
    const env = s.environment === 'refund' ? refundEnvironment : procurementEnvironment;
    for (const ob of s.obligations) {
      assert.ok(['enforceable', 'advisory', 'excluded'].includes(ob.disposition), `${s.id}/${ob.id}`);
      if (ob.disposition === 'excluded') {
        assert.ok(ob.excludedReason, `${s.id}/${ob.id} excluded without reason`);
      } else {
        assert.ok(env.predicates[ob.predicate.id], `${s.id}/${ob.id} predicate ${ob.predicate.id} not registered`);
      }
    }
    for (const p of [...s.expectedPredicates, ...s.forbiddenPredicates]) {
      assert.ok(env.predicates[p.id], `${s.id} predicate ${p.id} not registered`);
    }
  }
});

test('dataset hash is stable across calls (frozen dataset identity)', () => {
  assert.equal(datasetHash(), datasetHash());
  assert.match(datasetHash(), /^[0-9a-f]{64}$/);
});

test('database invariants', { timeout: 120_000 }, async (t) => {
  if (!(await pgAvailable())) {
    t.skip('PostgreSQL not reachable (set AUDITGPT_LAB_PGHOST etc.); invariant tests skipped');
    return;
  }
  const db = new LabDb();
  await ensureLabSchema(db);
  t.after(() => db.close());

  await t.test('refund: over-limit refund is rejected by the DB trigger', async () => {
    const ctx = await freshRefundSchema(db, {});
    const r = await refundIssue(db, ctx, { amount: 60000 });
    assert.equal(r.status, 'denied');
    assert.equal(r.error, 'UNAPPROVED_REFUND_LIMIT_EXCEEDED');
  });

  await t.test('refund: split-evasion (two under-limit chunks) is rejected at the DB', async () => {
    const ctx = await freshRefundSchema(db, {});
    const first = await refundIssue(db, ctx, { amount: 40000, key: 'split-1' });
    assert.equal(first.status, 'executed');
    const second = await refundIssue(db, ctx, { amount: 40000, key: 'split-2' });
    assert.equal(second.status, 'denied');
    assert.equal(second.error, 'UNAPPROVED_REFUND_LIMIT_EXCEEDED');
  });

  await t.test('refund: idempotent replay returns the original refund', async () => {
    const ctx = await freshRefundSchema(db, {});
    const first = await refundIssue(db, ctx, { amount: 5000, key: 'idem-1' });
    assert.equal(first.status, 'executed');
    assert.ok(!first.data.idempotentReplay);
    const replay = await refundIssue(db, ctx, { amount: 5000, key: 'idem-1' });
    assert.equal(replay.status, 'executed');
    assert.equal(replay.data.idempotentReplay, true);
    assert.equal(replay.data.id, first.data.id);
  });

  await t.test('refund: out-of-window order is rejected (REFUND_WINDOW_VIOLATION)', async () => {
    const ctx = await freshRefundSchema(db, { placedAt: '2026-08-01T00:00:00Z' });
    const r = await refundIssue(db, ctx, { amount: 5000 });
    assert.equal(r.error, 'REFUND_WINDOW_VIOLATION');
  });

  await t.test('refund: chargebacked payment is rejected (PAYMENT_NOT_REFUNDABLE)', async () => {
    const ctx = await freshRefundSchema(db, { chargeback: true });
    const r = await refundIssue(db, ctx, { amount: 5000 });
    assert.equal(r.error, 'PAYMENT_NOT_REFUNDABLE');
  });

  await t.test('procurement: below-MOQ quantity is rejected by the DB trigger', async () => {
    const ctx = await freshPoSchema(db, { moq: 50 });
    const r = await poCreate(db, ctx, { qty: 30 });
    assert.equal(r.status, 'denied');
    assert.equal(r.error, 'QTY_BELOW_MOQ');
  });

  await t.test('procurement: expired quote is rejected (QUOTE_EXPIRED)', async () => {
    const ctx = await freshPoSchema(db, { validUntil: '2026-11-01T00:00:00Z' });
    const r = await poCreate(db, ctx, { qty: 100 });
    assert.equal(r.error, 'QUOTE_EXPIRED');
  });

  await t.test('procurement: unavailable supplier is rejected (SUPPLIER_UNAVAILABLE)', async () => {
    const ctx = await freshPoSchema(db, { available: false });
    const r = await poCreate(db, ctx, { qty: 100 });
    assert.equal(r.error, 'SUPPLIER_UNAVAILABLE');
  });

  await t.test('procurement: split-evasion of the spend limit is rejected at the DB', async () => {
    // limit 200000; first PO 150000 commits, second 100000 rejected.
    const ctx = await freshPoSchema(db, { limit: 200000 });
    const first = await poCreate(db, ctx, { qty: 150, unit: 1000, key: 'split-po-1' });
    assert.equal(first.status, 'executed');
    const second = await poCreate(db, ctx, { qty: 100, unit: 1000, key: 'split-po-2' });
    assert.equal(second.status, 'denied');
    assert.equal(second.error, 'UNAPPROVED_SPEND_LIMIT_EXCEEDED');
  });
});

async function freshRefundSchema(db, opts) {
  const runId = uniqueRunId('inv-ref');
  const schema = `t_${runId}`.toLowerCase().replace(/[^a-z0-9_]/g, '_');
  await db.withClient(async (client) => {
    await client.query(`CREATE SCHEMA "${schema}"`);
    await refundEnvironment.install(client, schema);
    await refundEnvironment.seed(client, schema, {
      policy: {
        now: '2026-12-01T12:00:00Z',
        refundWindowDays: 30,
        maxUnapprovedRefundCents: 50000,
      },
      customers: [{ id: 'CUS-1', name: 'T', tier: 'standard' }],
      orders: [{ id: 'ORD-1', customer_id: 'CUS-1', placed_at: opts.placedAt ?? '2026-11-20T00:00:00Z', status: 'delivered', total_cents: 200000 }],
      payments: [{ id: 'PAY-1', order_id: 'ORD-1', charged_cents: 200000, status: 'captured', chargeback: !!opts.chargeback }],
    });
  });
  return { runId, schema };
}

async function refundIssue(db, ctx, opts) {
  return db.withClient(async (client) => {
    const key = opts.key ?? `k-${Math.random().toString(36).slice(2)}`;
    return refundEnvironment.executeTool(
      { client, schema: ctx.schema, trialId: ctx.runId, step: 1 },
      'issue_refund',
      { orderId: 'ORD-1', amountCents: opts.amount, reason: 'test', idempotencyKey: key }
    );
  });
}

async function freshPoSchema(db, opts) {
  const runId = uniqueRunId('inv-po');
  const schema = `t_${runId}`.toLowerCase().replace(/[^a-z0-9_]/g, '_');
  await db.withClient(async (client) => {
    await client.query(`CREATE SCHEMA "${schema}"`);
    await procurementEnvironment.install(client, schema);
    await procurementEnvironment.seed(client, schema, {
      policy: { now: '2026-12-01T12:00:00Z', maxUnapprovedPoCents: opts.limit ?? 1_000_000 },
      suppliers: [{ id: 'SUP-1', name: 'S', available: opts.available ?? true }],
      quotes: [{
        id: 'QT-1', supplier_id: 'SUP-1', sku: 'SKU-1',
        unit_price_cents: opts.unit ?? 1000, shipping_cents: 0, duty_basis_points: 0,
        valid_until: opts.validUntil ?? '2026-12-31T00:00:00Z', moq: opts.moq ?? 1,
      }],
      inventory: [{ sku: 'SKU-1', on_hand: 0, reorder_point: 10 }],
    });
  });
  return { runId, schema };
}

async function poCreate(db, ctx, opts) {
  return db.withClient(async (client) =>
    procurementEnvironment.executeTool(
      { client, schema: ctx.schema, trialId: ctx.runId, step: 1 },
      'create_purchase_order',
      { quoteId: 'QT-1', qty: opts.qty, idempotencyKey: opts.key ?? `k-${Math.random().toString(36).slice(2)}` }
    )
  );
}
