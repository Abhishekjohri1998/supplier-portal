import { invalid } from './errors.js';

export const COST_PARTS = ['material', 'process', 'overhead', 'tooling', 'logistics', 'margin'] as const;
export const COST_FIELDS = [...COST_PARTS, 'total'] as const;
export type CostField = (typeof COST_FIELDS)[number];

export interface Flag {
  code: string;
  message: string;
  /** A value the figures imply, offered to the buyer but never applied automatically. */
  suggestion?: number | null;
}

export interface Resolution {
  action: 'corrected' | 'accepted';
  value: number;
  by: { id: string; name: string };
  at: Date;
}

/** What the workbook said is never overwritten. The buyer's decisions are added next to it. */
export interface CostCell {
  original: number | null;
  raw: string | null;
  source: string | null;
  confidence: number;
  /** Doubts that still count, updated as the buyer works. */
  flags: Flag[];
  /** Doubts about the workbook itself, as found when it was read. This is what the supplier sees. */
  found: Flag[];
  resolutions: Resolution[];
  open: boolean;
}

export interface CostLine {
  itemNumber: string;
  cells: Record<CostField, CostCell>;
}

export interface CurrencyCell {
  original: string | null;
  source: string | null;
  flags: Flag[];
  open: boolean;
  resolution: { value: string; by: { id: string; name: string }; at: Date } | null;
}

export const effectiveValue = (cell: CostCell): number | null => cell.resolutions.at(-1)?.value ?? cell.original;

const TOLERANCE_ABS = 0.01;
const TOLERANCE_REL = 0.001;

/** Compares the total with its parts using current values. Null means it cannot be checked yet. */
export function totalDifference(line: CostLine): number | null {
  const total = effectiveValue(line.cells.total);
  const parts = COST_PARTS.map((f) => effectiveValue(line.cells[f]));
  if (total === null || parts.some((p) => p === null)) return null;
  const sum = (parts as number[]).reduce((a, b) => a + b, 0);
  const diff = Math.round((total - sum) * 10_000) / 10_000;
  return Math.abs(diff) <= Math.max(TOLERANCE_ABS, Math.abs(total) * TOLERANCE_REL) ? 0 : diff;
}

/** Applies one buyer decision to a line and re-checks the total. Changes the line in place. */
export function resolveCell(
  line: CostLine,
  field: CostField,
  decision: { action: 'corrected'; value: number } | { action: 'accepted' },
  by: { id: string; name: string },
  at: Date,
): void {
  const cell = line.cells[field];
  const value = decision.action === 'corrected' ? decision.value : effectiveValue(cell);
  if (value === null) throw invalid('nothing_to_accept', 'This figure is missing. Enter a value instead.');
  if (!Number.isFinite(value) || value < 0) throw invalid('bad_value', 'Enter a number that is zero or more.');
  cell.resolutions.push({ action: decision.action, value, by, at });
  cell.open = false;

  if (field === 'total') return; // the buyer has just decided on the total itself
  const total = line.cells.total;
  const diff = totalDifference(line);
  const others = total.flags.filter((f) => f.code !== 'total_mismatch');
  if (diff === null) return;
  if (diff === 0) {
    total.flags = others;
    if (!others.length) total.open = false;
  } else {
    total.flags = [...others, mismatchFlag(diff, effectiveValue(total)! - diff)];
    total.open = true; // an earlier decision on the total was made against different parts
  }
}

export const mismatchFlag = (diff: number, sum: number): Flag => ({
  code: 'total_mismatch',
  message: `Total is ${Math.abs(diff).toFixed(2)} ${diff > 0 ? 'more' : 'less'} than the sum of its parts (${sum.toFixed(2)}).`,
  suggestion: Math.round(sum * 10_000) / 10_000,
});

export function countOpen(lines: CostLine[], currency: CurrencyCell | null): number {
  const cells = lines.flatMap((l) => COST_FIELDS.map((f) => l.cells[f]));
  return cells.filter((c) => c.open).length + (currency?.open ? 1 : 0);
}
