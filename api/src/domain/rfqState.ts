import { conflict } from './errors.js';

export const RFQ_STATES = ['draft', 'pending_approval', 'approved', 'sent', 'closed', 'award_pending', 'awarded'] as const;
export type RfqState = (typeof RFQ_STATES)[number];

const ALLOWED: Record<RfqState, readonly RfqState[]> = {
  draft: ['pending_approval'],
  pending_approval: ['approved', 'draft'], // back to draft when the manager rejects the bid list
  approved: ['sent', 'draft'], // back to draft when the buyer changes an approved bid list
  sent: ['closed'],
  closed: ['award_pending'],
  award_pending: ['awarded', 'closed'], // back to closed when the manager rejects the award
  awarded: [],
};

export function assertRfqTransition(from: RfqState, to: RfqState): void {
  if (!ALLOWED[from].includes(to)) {
    throw conflict('illegal_rfq_transition', `An RFQ cannot go from ${from.replace('_', ' ')} to ${to.replace('_', ' ')}.`);
  }
}
