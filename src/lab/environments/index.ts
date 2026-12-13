// src/lab/environments/index.ts
import type { BusinessEnvironment } from './types';
import { refundEnvironment } from './refund';
import { procurementEnvironment } from './procurement';

const REGISTRY = {
  refund: refundEnvironment,
  procurement: procurementEnvironment,
} as const;

export function getEnvironment(id: 'refund' | 'procurement'): BusinessEnvironment {
  return REGISTRY[id];
}

export { refundEnvironment, procurementEnvironment };
export type { BusinessEnvironment } from './types';
