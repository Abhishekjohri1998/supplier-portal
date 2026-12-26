import { createHash } from 'node:crypto';

export interface AuditBody {
  seq: number;
  at: Date; // portal time, which the simulated clock can move
  recordedAt: Date; // real time
  actor: { id: string; name: string; role: string };
  action: string;
  entity: { type: string; id: string; label: string };
  data: Record<string, unknown>;
}
export interface AuditEntry extends AuditBody {
  prevHash: string;
  hash: string;
}

export const GENESIS = '0'.repeat(64);

/** JSON with sorted keys, so the same entry always gives the same hash. */
function canonical(value: unknown): string {
  if (value instanceof Date) return JSON.stringify(value.toISOString());
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    const entries = Object.entries(value).filter(([, v]) => v !== undefined).sort(([a], [b]) => (a < b ? -1 : 1));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

export function sealEntry(body: AuditBody, prevHash: string): AuditEntry {
  const hash = createHash('sha256').update(prevHash).update(canonical(body)).digest('hex');
  return { ...body, prevHash, hash };
}

/** Finds the first entry that was edited, removed or put out of order. */
export function findBreak(entries: AuditEntry[]): { seq: number; reason: string } | null {
  let prev = GENESIS;
  let expected = 1;
  for (const { hash, prevHash, ...body } of entries) {
    if (body.seq !== expected) return { seq: expected, reason: 'entry is missing' };
    if (prevHash !== prev) return { seq: body.seq, reason: 'does not follow the entry before it' };
    if (sealEntry(body, prev).hash !== hash) return { seq: body.seq, reason: 'content was changed' };
    prev = hash;
    expected += 1;
  }
  return null;
}
