import { describe, expect, it } from 'vitest';
import { type AuditEntry, findBreak, GENESIS, sealEntry } from '../src/domain/audit.js';
import { COST_FIELDS, type CostField, type CostLine, countOpen, effectiveValue, resolveCell, totalDifference } from '../src/domain/costs.js';
import { assertRfqTransition, RFQ_STATES } from '../src/domain/rfqState.js';
import { assertSupplierTransition, canReceiveRfq, SUPPLIER_STATES } from '../src/domain/supplierState.js';

const allowed = (check: () => void) => { try { check(); return true; } catch { return false; } };

describe('supplier states', () => {
  // Written out from the brief, so the test does not simply repeat the table in the code.
  const legal = ['candidate>approved', 'approved>active', 'candidate>blocked', 'approved>blocked', 'active>blocked'];
  const all = SUPPLIER_STATES.flatMap((from) => SUPPLIER_STATES.map((to) => [from, to] as const));
  it.each(all)('%s to %s', (from, to) => {
    expect(allowed(() => assertSupplierTransition(from, to))).toBe(legal.includes(`${from}>${to}`));
  });
  it('explains a refused move', () => {
    expect(() => assertSupplierTransition('candidate', 'active')).toThrow('A supplier cannot go from candidate to active. It can only become: approved, blocked.');
  });
  it('lets only approved and active suppliers receive an RFQ', () => {
    expect(SUPPLIER_STATES.filter(canReceiveRfq)).toEqual(['approved', 'active']);
  });
});

describe('RFQ states', () => {
  const legal = ['draft>pending_approval', 'pending_approval>approved', 'pending_approval>draft', 'approved>sent', 'approved>draft', 'sent>closed', 'closed>award_pending', 'award_pending>awarded', 'award_pending>closed'];
  it('allows exactly the moves in the life cycle', () => {
    const found = RFQ_STATES.flatMap((from) => RFQ_STATES.filter((to) => allowed(() => assertRfqTransition(from, to))).map((to) => `${from}>${to}`));
    expect(found.sort()).toEqual([...legal].sort());
  });
});

describe('buyer decisions on figures', () => {
  const by = { id: '1', name: 'Bea' };
  const at = new Date(0);
  const line = (values: Partial<Record<CostField, number | null>> = {}): CostLine => ({
    itemNumber: 'A',
    cells: Object.fromEntries(COST_FIELDS.map((f) => {
      const original = f in values ? values[f]! : f === 'total' ? 60 : 10;
      return [f, { original, raw: null, source: null, confidence: 1, flags: original === null ? [{ code: 'missing', message: '' }] : [], resolutions: [], open: original === null }];
    })) as unknown as CostLine['cells'],
  });

  it('keeps the original next to every correction', () => {
    const l = line({ overhead: null });
    resolveCell(l, 'overhead', { action: 'corrected', value: 9 }, by, at);
    resolveCell(l, 'overhead', { action: 'corrected', value: 10 }, by, at);
    expect(l.cells.overhead.original).toBeNull();
    expect(l.cells.overhead.resolutions.map((r) => r.value)).toEqual([9, 10]);
    expect(effectiveValue(l.cells.overhead)).toBe(10);
  });
  it('raises a total mismatch when a correction breaks the sum, and clears it when the sum is right again', () => {
    const l = line();
    resolveCell(l, 'material', { action: 'corrected', value: 15 }, by, at);
    expect(totalDifference(l)).toBe(-5);
    expect(l.cells.total).toMatchObject({ open: true, flags: [{ code: 'total_mismatch', suggestion: 65 }] });
    resolveCell(l, 'material', { action: 'corrected', value: 10 }, by, at);
    expect(l.cells.total).toMatchObject({ open: false, flags: [] });
  });
  it('lets the buyer accept a total that does not add up, until a part changes again', () => {
    const l = line({ total: 61 });
    l.cells.total.open = true;
    resolveCell(l, 'total', { action: 'accepted' }, by, at);
    expect(countOpen([l], null)).toBe(0);
    resolveCell(l, 'process', { action: 'corrected', value: 12 }, by, at);
    expect(l.cells.total.open).toBe(true);
  });
  it('cannot accept a figure that is not there', () => {
    expect(() => resolveCell(line({ margin: null }), 'margin', { action: 'accepted' }, by, at)).toThrow('missing');
  });
  it('ignores rounding differences of a cent', () => {
    expect(totalDifference(line({ total: 60.01 }))).toBe(0);
  });
});

describe('audit chain', () => {
  const chain = (n: number) => {
    const entries: AuditEntry[] = [];
    for (let seq = 1; seq <= n; seq++) {
      entries.push(sealEntry({ seq, at: new Date(seq), recordedAt: new Date(seq), actor: { id: '1', name: 'Bea', role: 'buyer' }, action: 'x', entity: { type: 'rfq', id: '1', label: 'RFQ-1' }, data: { b: 1, a: [seq] } }, entries.at(-1)?.hash ?? GENESIS));
    }
    return entries;
  };
  it('accepts an untouched log', () => expect(findBreak(chain(5))).toBeNull());
  it('finds an edited entry', () => {
    const log = chain(5);
    log[2] = { ...log[2]!, action: 'y' };
    expect(findBreak(log)).toEqual({ seq: 3, reason: 'content was changed' });
  });
  it('finds a deleted entry', () => {
    const log = chain(5);
    log.splice(1, 1);
    expect(findBreak(log)?.seq).toBe(2);
  });
  it('finds an entry that was edited and sealed again', () => {
    const log = chain(5);
    const { hash: _h, prevHash, ...body } = log[2]!;
    log[2] = sealEntry({ ...body, action: 'y' }, prevHash);
    expect(findBreak(log)).toEqual({ seq: 4, reason: 'does not follow the entry before it' });
  });
});
