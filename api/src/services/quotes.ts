import { createHash } from 'node:crypto';
import { finished } from 'node:stream/promises';
import { type ClientSession, ObjectId } from 'mongodb';
import { type Actor, audit, change, type Change, type Ctx, ref } from '../context.js';
import type { QuoteVersion } from '../db.js';
import { type CostField, countOpen, resolveCell } from '../domain/costs.js';
import { AppError, conflict, forbidden, invalid, notFound } from '../domain/errors.js';
import { canReceiveRfq } from '../domain/supplierState.js';

export const quoteChanged = (v: QuoteVersion): Change[] => [{ topic: 'quotes', rfqId: v.rfqId.toHexString(), supplierIds: [v.supplierId.toHexString()] }];

/**
 * The gate for everything a supplier does with an RFQ. The company always comes from the signed-in session.
 * An RFQ the supplier was not invited to looks the same as one that does not exist.
 */
export async function requireInvitation(ctx: Ctx, supplierId: ObjectId, rfqId: ObjectId, session?: ClientSession) {
  const invitation = await ctx.store.c.invitations.findOne({ rfqId, supplierId }, { session });
  if (!invitation) throw notFound('RFQ');
  return invitation;
}

export async function submitQuote(ctx: Ctx, actor: Actor, rfqId: ObjectId, upload: { name: string; data: Buffer }): Promise<QuoteVersion> {
  const supplierId = actor.supplierId!;
  await requireInvitation(ctx, supplierId, rfqId);
  await assertCanSubmit(ctx, supplierId, rfqId); // a quick answer before storing the file; checked again below
  if (!/\.xlsx$/i.test(upload.name) || upload.data.subarray(0, 2).toString('latin1') !== 'PK') {
    throw new AppError(415, 'not_a_workbook', 'Upload the cost breakdown as an Excel .xlsx file.');
  }
  const stream = ctx.store.files.openUploadStream(upload.name, { metadata: { supplierId, rfqId } });
  stream.end(upload.data);
  await finished(stream);
  try {
    return await change(ctx, quoteChanged, async (s) => {
      const rfq = await assertCanSubmit(ctx, supplierId, rfqId, s);
      // Counting on the invitation makes two uploads at once queue up instead of sharing a number.
      const invitation = await ctx.store.c.invitations.findOneAndUpdate({ rfqId, supplierId }, { $inc: { quoteCount: 1 } }, { session: s, returnDocument: 'after' });
      const version: QuoteVersion = {
        _id: new ObjectId(), rfqId, supplierId, version: invitation!.quoteCount, status: 'queued', statusNote: null,
        file: { id: stream.id, name: upload.name, size: upload.data.length, sha256: createHash('sha256').update(upload.data).digest('hex') },
        submittedBy: ref(actor), submittedAt: ctx.clock.now(), currency: null, lines: [], notes: [], openCount: 0, confirmedBy: null, confirmedAt: null, rev: 0,
      };
      await ctx.store.c.quoteVersions.insertOne(version, { session: s });
      await ctx.store.c.jobs.insertOne({ _id: new ObjectId(), type: 'extract', versionId: version._id, status: 'queued', attempts: 0, runAt: new Date(), lockedUntil: null, lastError: null }, { session: s });
      await audit(ctx, s, {
        actor, action: 'quote.submitted', entity: { type: 'quote', id: version._id, label: `${rfq.code} v${version.version}` },
        data: { supplier: actor.name, file: version.file.name, sha256: version.file.sha256 },
      });
      return version;
    });
  } catch (error) {
    await ctx.store.files.delete(stream.id).catch(() => {});
    throw error;
  }
}

async function assertCanSubmit(ctx: Ctx, supplierId: ObjectId, rfqId: ObjectId, session?: ClientSession) {
  const [rfq, supplier] = [await ctx.store.c.rfqs.findOne({ _id: rfqId }, { session }), await ctx.store.c.suppliers.findOne({ _id: supplierId }, { session })];
  if (!rfq) throw notFound('RFQ');
  if (!supplier || !canReceiveRfq(supplier.state)) throw forbidden('Your company cannot submit quotes at the moment. Please contact the buyer.');
  // The time decides, not the background job, so a slow job can never let a late quote in.
  if (rfq.status !== 'sent' || !rfq.deadline || ctx.clock.now() >= rfq.deadline) throw conflict('deadline_passed', 'The deadline has passed, so this RFQ no longer accepts quotes.');
  return rfq;
}

export type Decision =
  | { target: 'cell'; itemNumber: string; field: CostField; action: 'corrected'; value: number }
  | { target: 'cell'; itemNumber: string; field: CostField; action: 'accepted' }
  | { target: 'currency' };

export function decideFigure(ctx: Ctx, actor: Actor, versionId: ObjectId, rev: number, decision: Decision): Promise<QuoteVersion> {
  return change(ctx, quoteChanged, async (s) => {
    const { quoteVersions, rfqs } = ctx.store.c;
    const version = await quoteVersions.findOne({ _id: versionId }, { session: s });
    if (!version) throw notFound('Quote');
    if (version.status !== 'to_confirm') throw conflict('quote_locked', 'Figures can only be changed while the quote is waiting to be confirmed.');
    const rfq = (await rfqs.findOne({ _id: version.rfqId }, { session: s }))!;
    const at = ctx.clock.now();
    let data: Record<string, unknown>;
    if (decision.target === 'currency') {
      if (!version.currency?.open) throw conflict('nothing_to_accept', 'The currency has already been settled.');
      version.currency.resolution = { value: rfq.currency, by: ref(actor), at };
      version.currency.open = false;
      data = { field: 'currency', original: version.currency.original, value: rfq.currency };
    } else {
      const line = version.lines.find((l) => l.itemNumber === decision.itemNumber);
      if (!line) throw notFound('Line');
      resolveCell(line, decision.field, decision, ref(actor), at);
      const cell = line.cells[decision.field];
      data = { item: decision.itemNumber, field: decision.field, action: decision.action, original: cell.original, value: cell.resolutions.at(-1)!.value };
    }
    const openCount = countOpen(version.lines, version.currency);
    const saved = await quoteVersions.findOneAndUpdate(
      { _id: versionId, rev, status: 'to_confirm' },
      { $set: { lines: version.lines, currency: version.currency, openCount }, $inc: { rev: 1 } },
      { session: s, returnDocument: 'after' },
    );
    if (!saved) throw conflict('changed_meanwhile', 'Someone else changed this quote. The latest figures are now shown; please check and try again.');
    await audit(ctx, s, { actor, action: 'quote.figure_decided', entity: { type: 'quote', id: versionId, label: `${rfq.code} v${version.version}` }, data });
    return saved;
  });
}

export function confirmQuote(ctx: Ctx, actor: Actor, versionId: ObjectId, rev: number): Promise<QuoteVersion> {
  return change(ctx, quoteChanged, async (s) => {
    const { quoteVersions, rfqs } = ctx.store.c;
    const version = await quoteVersions.findOne({ _id: versionId }, { session: s });
    if (!version) throw notFound('Quote');
    if (version.status !== 'to_confirm') throw conflict('quote_locked', 'This quote is not waiting to be confirmed.');
    if (countOpen(version.lines, version.currency)) throw invalid('open_flags', 'Settle every highlighted figure before confirming.');
    const saved = await quoteVersions.findOneAndUpdate(
      { _id: versionId, rev, status: 'to_confirm' },
      { $set: { status: 'confirmed', confirmedBy: ref(actor), confirmedAt: ctx.clock.now() }, $inc: { rev: 1 } },
      { session: s, returnDocument: 'after' },
    );
    if (!saved) throw conflict('changed_meanwhile', 'Someone else changed this quote. Check the figures and try again.');
    const rfq = await rfqs.findOne({ _id: version.rfqId }, { session: s });
    await audit(ctx, s, { actor, action: 'quote.confirmed', entity: { type: 'quote', id: versionId, label: `${rfq!.code} v${version.version}` } });
    return saved;
  });
}

/** What a supplier may see of its own quote: its figures and the doubts, not the buyer's decisions. */
export const supplierView = (v: QuoteVersion) => ({
  id: v._id, version: v.version, status: v.status, statusNote: v.statusNote, submittedAt: v.submittedAt, submittedBy: v.submittedBy.name,
  file: { id: v.file.id, name: v.file.name, size: v.file.size },
  currency: v.currency && { original: v.currency.original, flags: v.currency.flags },
  lines: v.lines.map((l) => ({ itemNumber: l.itemNumber, cells: Object.fromEntries(Object.entries(l.cells).map(([f, c]) => [f, { original: c.original, flags: c.found }])) })),
  notes: v.notes,
});
