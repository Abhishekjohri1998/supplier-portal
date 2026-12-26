import { conflict } from './errors.js';

export const SUPPLIER_STATES = ['candidate', 'approved', 'active', 'blocked'] as const;
export type SupplierState = (typeof SUPPLIER_STATES)[number];

/** Every allowed move. Blocked has no way out here; reinstating a supplier is a new assessment. */
const ALLOWED: Record<SupplierState, readonly SupplierState[]> = {
  candidate: ['approved', 'blocked'],
  approved: ['active', 'blocked'],
  active: ['blocked'],
  blocked: [],
};

export const nextSupplierStates = (from: SupplierState) => ALLOWED[from];

export function assertSupplierTransition(from: SupplierState, to: SupplierState): void {
  if (ALLOWED[from].includes(to)) return;
  const options = ALLOWED[from].length ? `It can only become: ${ALLOWED[from].join(', ')}.` : 'It cannot change state.';
  throw conflict('illegal_supplier_transition', `A supplier cannot go from ${from} to ${to}. ${options}`);
}

/** The bid list rule: only these suppliers may be invited to quote. */
export const canReceiveRfq = (state: SupplierState) => state === 'approved' || state === 'active';
