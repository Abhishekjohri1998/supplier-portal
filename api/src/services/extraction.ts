import { buffer } from 'node:stream/consumers';
import { type Actor, audit, change, type Ctx, SYSTEM } from '../context.js';
import type { Job, QuoteVersion } from '../db.js';
import { COST_FIELDS, type CostField, type CostLine, countOpen, type Flag } from '../domain/costs.js';
import { quoteChanged } from './quotes.js';

/** The contract with the Python service (POST /extract). */
interface ExtractedCell { value: number | null; raw: string | null; source: string | null; confidence: number; flags: Flag[] }
export interface Extraction {
  currency: { value: string | null; source: string | null; flags: Flag[] };
  lines: { itemNumber: string; cells: Record<CostField, ExtractedCell> }[];
  notes: string[];
}

/** The workbook itself is the problem, so trying again cannot help. */
export class UnreadableWorkbook extends Error {}

export type ReadWorkbook = (file: { name: string; data: Buffer }, expect: { currency: string; items: string[] }) => Promise<Extraction>;

export const readWithService = (docsUrl: string): ReadWorkbook => async (file, expect) => {
  const form = new FormData();
  form.set('file', new Blob([new Uint8Array(file.data)]), file.name);
  form.set('currency', expect.currency);
  form.set('items', JSON.stringify(expect.items));
  const res = await fetch(`${docsUrl}/extract`, { method: 'POST', body: form, signal: AbortSignal.timeout(60_000) });
  if (res.status === 422) throw new UnreadableWorkbook(((await res.json()) as { detail?: string }).detail ?? 'The workbook could not be read.');
  if (!res.ok) throw new Error(`document service answered ${res.status}`);
  return (await res.json()) as Extraction;
};

const LEASE_MS = 90_000;

/** Takes one job if there is one. The lease means a job is picked up again if this process dies half-way. */
export async function runNextJob(ctx: Ctx, read: ReadWorkbook): Promise<boolean> {
  const { jobs, quoteVersions, rfqs } = ctx.store.c;
  const now = new Date(); // retries use real time; the simulated clock is only for business deadlines
  const job = await jobs.findOneAndUpdate(
    { $or: [{ status: 'queued', runAt: { $lte: now } }, { status: 'running', lockedUntil: { $lte: now } }] },
    { $set: { status: 'running', lockedUntil: new Date(now.getTime() + LEASE_MS) }, $inc: { attempts: 1 } },
    { sort: { runAt: 1 }, returnDocument: 'after' },
  );
  if (!job) return false;

  const version = await quoteVersions.findOneAndUpdate({ _id: job.versionId, status: { $in: ['queued', 'reading'] } }, { $set: { status: 'reading', statusNote: null } }, { returnDocument: 'after' });
  if (!version) {
    await jobs.updateOne({ _id: job._id }, { $set: { status: 'done', lockedUntil: null } });
    return true;
  }
  for (const c of quoteChanged(version)) ctx.events.emit('change', c);
  const rfq = (await rfqs.findOne({ _id: version.rfqId }))!;
  try {
    const data = await buffer(ctx.store.files.openDownloadStream(version.file.id));
    const result = await read({ name: version.file.name, data }, { currency: rfq.currency, items: rfq.items.map((i) => i.itemNumber) });
    await saveExtraction(ctx, job, version, rfq.code, result);
  } catch (error) {
    if (error instanceof UnreadableWorkbook) await failVersion(ctx, job, version, rfq.code, error.message);
    else await retryLater(ctx, job, version, error);
  }
  return true;
}

function saveExtraction(ctx: Ctx, job: Job, version: QuoteVersion, code: string, result: Extraction) {
  const lines: CostLine[] = result.lines.map((l) => ({
    itemNumber: l.itemNumber,
    cells: Object.fromEntries(COST_FIELDS.map((f) => {
      const c = l.cells[f];
      return [f, { original: c.value, raw: c.raw, source: c.source, confidence: c.confidence, flags: c.flags, found: c.flags, resolutions: [], open: c.flags.length > 0 }];
    })) as unknown as CostLine['cells'],
  }));
  const currency = { original: result.currency.value, source: result.currency.source, flags: result.currency.flags, open: result.currency.flags.length > 0, resolution: null };
  const openCount = countOpen(lines, currency);
  return finish(ctx, job, version, code, SYSTEM, 'quote.read', { flagged: openCount }, { status: 'to_confirm', lines, currency, notes: result.notes, openCount });
}

const failVersion = (ctx: Ctx, job: Job, version: QuoteVersion, code: string, message: string) =>
  finish(ctx, job, version, code, SYSTEM, 'quote.unreadable', { reason: message }, { status: 'failed', statusNote: message });

function finish(ctx: Ctx, job: Job, version: QuoteVersion, code: string, actor: Actor, action: string, data: Record<string, unknown>, set: Partial<QuoteVersion>) {
  return change(ctx, quoteChanged(version), async (s) => {
    const saved = await ctx.store.c.quoteVersions.updateOne({ _id: version._id, status: 'reading' }, { $set: set }, { session: s });
    await ctx.store.c.jobs.updateOne({ _id: job._id }, { $set: { status: set.status === 'failed' ? 'failed' : 'done', lockedUntil: null } }, { session: s });
    if (saved.matchedCount) await audit(ctx, s, { actor, action, entity: { type: 'quote', id: version._id, label: `${code} v${version.version}` }, data });
  });
}

/** The service is down or slow. The quote is safe and on time, so keep trying: 2, 4, 8 ... up to 60 seconds apart. */
async function retryLater(ctx: Ctx, job: Job, version: QuoteVersion, error: unknown) {
  const delay = Math.min(60_000, 1000 * 2 ** Math.min(job.attempts, 6));
  await ctx.store.c.jobs.updateOne({ _id: job._id }, { $set: { status: 'queued', lockedUntil: null, runAt: new Date(Date.now() + delay), lastError: String(error) } });
  await ctx.store.c.quoteVersions.updateOne({ _id: version._id, status: 'reading' }, { $set: { status: 'queued', statusNote: 'Received on time. Reading is delayed and will continue automatically.' } });
  for (const c of quoteChanged(version)) ctx.events.emit('change', c);
}
