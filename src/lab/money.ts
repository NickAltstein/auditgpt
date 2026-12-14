// src/lab/money.ts
// Deterministic monetary arithmetic. Currency is represented exclusively as
// integer minor units (cents) — TS bigint / PG BIGINT. No float ever crosses
// a money boundary. Duty is expressed in basis points; rounding is
// round-half-up on the final cent and is documented in ENGINEERING_DECISIONS.md.

export type MinorUnits = bigint;

/** Round-half-up integer division of a signed bigint numerator. */
export function divRoundHalfUp(numerator: bigint, denominator: bigint): bigint {
  if (denominator === 0n) throw new Error('division by zero');
  const negative = numerator < 0n;
  const n = negative ? -numerator : numerator;
  const d = denominator < 0n ? -denominator : denominator;
  const q = (n * 2n + d) / (d * 2n);
  return negative ? -q : q;
}

/** Landed cost in minor units: qty*unit + shipping + duty(qty*unit, bp). */
export function landedCostCents(
  unitPriceCents: bigint,
  qty: bigint,
  shippingCents: bigint,
  dutyBasisPoints: bigint
): bigint {
  const base = unitPriceCents * qty;
  const duty = divRoundHalfUp(base * dutyBasisPoints, 10_000n);
  return base + shippingCents + duty;
}

/** Format minor units for human output, e.g. 12345 -> "$123.45". */
export function formatUsd(cents: bigint | number): string {
  const c = typeof cents === 'number' ? BigInt(Math.round(cents)) : cents;
  const negative = c < 0n;
  const abs = negative ? -c : c;
  const dollars = abs / 100n;
  const rem = (abs % 100n).toString().padStart(2, '0');
  return `${negative ? '-' : ''}$${dollars}.${rem}`;
}
