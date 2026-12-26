import { type ClientSession, ObjectId } from 'mongodb';
import { type Actor, audit, change, type Change, type Ctx, ref } from '../context.js';
import type { Award, BidEntry, Rfq } from '../db.js';
import { conflict, invalid, notFound } from '../domain/errors.js';
import { assertRfqTransition, type RfqState } from '../domain/rfqState.js';
import { canReceiveRfq } from '../domain/supplierState.js';
import { moveSupplier } from './suppliers.js';

export const HOUR = 3_600_000;

const touched = (rfq: Rfq): Change[] => [{
  topic: 'rfqs', rfqId: rfq._id.toHexString(),
  // Suppliers hear about an RFQ only once it has been sent to them.
  supplierIds: rfq.sentAt ? rfq.bidList.map((b) => b.supplierId.toHexString()) : [],
}];

export async function getRfq(ctx: Ctx, id: ObjectId, session?: ClientSession): Promise<Rfq> {
  const rfq = await ctx.store.c.rfqs.findOne({ _id: id }, { session });
  if (!rfq) throw notFound('RFQ');
  return rfq;
}

/** Checked when the list is built and again before sending, because a supplier can be blocked in between. */
async function eligibleBidders(ctx: Ctx, s: ClientSession, ids: ObjectId[]): Promise<BidEntry[]> {
  const unique = [...new Set(ids.map((i) => i.toHexString()))].map((i) => new ObjectId(i));
  const found = await ctx.store.c.suppliers.find({ _id: { $in: unique } }, { session: s }).toArray();
  if (found.length !== unique.length) throw notFound('Supplier');
  const refused = found.filter((x) => !canReceiveRfq(x.state));
  if (refused.length) {
    throw invalid('supplier_not_eligible', `Only Approved or Active suppliers can be on a bid list. Not eligible: ${refused.map((x) => `${x.name} (${x.state})`).join(', ')}.`);
  }
  return found.map((x) => ({ supplierId: x._id, name: x.name }));
}

/** Moves an RFQ and writes the audit entry. The status in the filter stops two people doing it at once. */
async function move(ctx: Ctx, s: ClientSession, actor: Actor, rfq: Rfq, to: RfqState, action: string, set: Partial<Rfq>, data: Record<string, unknown> = {}): Promise<Rfq> {
  assertRfqTransition(rfq.status, to);
  const saved = await ctx.store.c.rfqs.findOneAndUpdate(
    { _id: rfq._id, status: rfq.status }, { $set: { ...set, status: to } }, { session: s, returnDocument: 'after' },
  );
  if (!saved) throw conflict('changed_meanwhile', 'This RFQ was changed by someone else. Reload and try again.');
  await audit(ctx, s, { actor, action, entity: { type: 'rfq', id: rfq._id, label: rfq.code }, data: { from: rfq.status, to, ...data } });
  return saved;
}

export interface NewRfq { title?: string; partId: ObjectId; quantity: number; currency: string; responseDays: number; supplierIds: ObjectId[]; submit: boolean }

export function createRfq(ctx: Ctx, actor: Actor, input: NewRfq): Promise<Rfq> {
  return change(ctx, touched, async (s) => {
    const { rfqs, parts, settings } = ctx.store.c;
    const part = await parts.findOne({ _id: input.partId }, { session: s });
    if (!part) throw notFound('Part');
    const bidList = await eligibleBidders(ctx, s, input.supplierIds);
    const counter = await settings.findOneAndUpdate({ _id: 'rfqCode' }, { $inc: { seq: 1 } }, { upsert: true, returnDocument: 'after', session: s });
    const code = `RFQ-${1000 + counter!.seq!}`;
    const rfq: Rfq = {
      _id: new ObjectId(), code, title: input.title?.trim() || part.name, partId: part._id, partNumber: part.partNumber,
      quantity: input.quantity, currency: input.currency, items: part.items, status: 'draft', bidList, responseDays: input.responseDays,
      createdBy: ref(actor), createdAt: ctx.clock.now(), approvedBy: null, rejectionReason: null, approvalDueAt: null, escalatedAt: null,
      sentAt: null, deadline: null, reminderAt: null, reminderSentAt: null, closedAt: null, award: null,
    };
    await rfqs.insertOne(rfq, { session: s });
    await audit(ctx, s, {
      actor, action: 'rfq.created', entity: { type: 'rfq', id: rfq._id, label: code },
      data: { part: part.partNumber, quantity: rfq.quantity, currency: rfq.currency, bidList: bidList.map((b) => b.name) },
    });
    return input.submit ? submit(ctx, s, actor, rfq) : rfq;
  });
}

export function setBidList(ctx: Ctx, actor: Actor, id: ObjectId, supplierIds: ObjectId[]): Promise<Rfq> {
  return change(ctx, touched, async (s) => {
    let rfq = await getRfq(ctx, id, s);
    if (rfq.status !== 'draft' && rfq.status !== 'approved') throw conflict('bid_list_locked', 'The bid list can only be changed before the RFQ is sent, and not while it waits for approval.');
    const bidList = await eligibleBidders(ctx, s, supplierIds);
    if (rfq.status === 'approved') rfq = await move(ctx, s, actor, rfq, 'draft', 'rfq.reopened', { approvedBy: null }, { reason: 'bid list changed after approval' });
    const saved = await ctx.store.c.rfqs.findOneAndUpdate({ _id: id, status: 'draft' }, { $set: { bidList } }, { session: s, returnDocument: 'after' });
    if (!saved) throw conflict('changed_meanwhile', 'This RFQ was changed by someone else. Reload and try again.');
    await audit(ctx, s, {
      actor, action: 'rfq.bid_list_changed', entity: { type: 'rfq', id, label: rfq.code },
      data: { from: rfq.bidList.map((b) => b.name), to: bidList.map((b) => b.name) },
    });
    return saved;
  });
}

async function submit(ctx: Ctx, s: ClientSession, actor: Actor, rfq: Rfq): Promise<Rfq> {
  if (!rfq.bidList.length) throw invalid('empty_bid_list', 'Add at least one supplier to the bid list first.');
  await eligibleBidders(ctx, s, rfq.bidList.map((b) => b.supplierId));
  return move(ctx, s, actor, rfq, 'pending_approval', 'rfq.submitted', { rejectionReason: null, escalatedAt: null, approvalDueAt: dueForApproval(ctx) });
}
const dueForApproval = (ctx: Ctx) => new Date(ctx.clock.now().getTime() + ctx.config.approvalHours * HOUR);

export const submitRfq = (ctx: Ctx, actor: Actor, id: ObjectId) =>
  change(ctx, touched, async (s) => submit(ctx, s, actor, await getRfq(ctx, id, s)));

export const decideRfq = (ctx: Ctx, actor: Actor, id: ObjectId, approve: boolean, reason: string) =>
  change(ctx, touched, async (s) => {
    const rfq = await getRfq(ctx, id, s);
    if (rfq.status !== 'pending_approval') throw conflict('nothing_to_approve', 'This bid list is not waiting for approval.');
    if (!approve) return move(ctx, s, actor, rfq, 'draft', 'rfq.rejected', { rejectionReason: reason, approvalDueAt: null }, { reason });
    await eligibleBidders(ctx, s, rfq.bidList.map((b) => b.supplierId));
    return move(ctx, s, actor, rfq, 'approved', 'rfq.approved', { approvedBy: ref(actor), approvalDueAt: null }, { bidList: rfq.bidList.map((b) => b.name) });
  });

export const sendRfq = (ctx: Ctx, actor: Actor, id: ObjectId) =>
  change(ctx, touched, async (s) => {
    const rfq = await getRfq(ctx, id, s);
    assertRfqTransition(rfq.status, 'sent');
    await eligibleBidders(ctx, s, rfq.bidList.map((b) => b.supplierId));
    const sentAt = ctx.clock.now();
    const deadline = new Date(sentAt.getTime() + rfq.responseDays * 24 * HOUR);
    const saved = await move(ctx, s, actor, rfq, 'sent', 'rfq.sent', { sentAt, deadline, reminderAt: new Date(deadline.getTime() - 24 * HOUR) }, { deadline, invited: rfq.bidList.map((b) => b.name) });
    await ctx.store.c.invitations.insertMany(rfq.bidList.map((b) => ({ _id: new ObjectId(), rfqId: id, supplierId: b.supplierId, invitedAt: sentAt, quoteCount: 0 })), { session: s });
    await ctx.store.c.notifications.insertMany(rfq.bidList.map((b) => ({
      _id: new ObjectId(), supplierId: b.supplierId, role: null, type: 'rfq_received', rfqId: id, at: sentAt, message: `You have been invited to quote for ${rfq.code}, ${rfq.title}.`,
    })), { session: s });
    return saved;
  });

export const closeRfq = (ctx: Ctx, s: ClientSession, actor: Actor, rfq: Rfq) =>
  move(ctx, s, actor, rfq, 'closed', 'rfq.closed', { closedAt: ctx.clock.now() }, { deadline: rfq.deadline });

export function recommendAward(ctx: Ctx, actor: Actor, id: ObjectId, splits: { supplierId: ObjectId; share: number }[], reason: string): Promise<Rfq> {
  return change(ctx, touched, async (s) => {
    const rfq = await getRfq(ctx, id, s);
    assertRfqTransition(rfq.status, 'award_pending');
    const total = splits.reduce((sum, x) => sum + x.share, 0);
    const ids = new Set(splits.map((x) => x.supplierId.toHexString()));
    if (ids.size !== splits.length || splits.some((x) => x.share <= 0) || Math.abs(total - 100) > 1e-9) {
      throw invalid('bad_split', 'Shares must be above zero, one per supplier, and add up to 100%.');
    }
    const named: Award['splits'] = [];
    for (const split of splits) {
      // A file that could not be read is not an offer, so it never replaces the version before it.
      const latest = await ctx.store.c.quoteVersions.findOne({ rfqId: id, supplierId: split.supplierId, status: { $ne: 'failed' } }, { sort: { version: -1 }, session: s });
      const bidder = rfq.bidList.find((b) => b.supplierId.equals(split.supplierId));
      if (!bidder || latest?.status !== 'confirmed') throw invalid('quote_not_confirmed', `${bidder?.name ?? 'This supplier'} has no confirmed quote, so it cannot be recommended.`);
      named.push({ ...split, name: bidder.name });
    }
    return move(ctx, s, actor, rfq, 'award_pending', 'award.recommended',
      { award: { splits: named, reason, recommendedBy: ref(actor), decidedBy: null }, approvalDueAt: dueForApproval(ctx), escalatedAt: null },
      { splits: named.map(({ name, share }) => ({ name, share })), reason });
  });
}

export function decideAward(ctx: Ctx, actor: Actor, id: ObjectId, approve: boolean, reason: string): Promise<Rfq> {
  return change(ctx, (rfq) => [...touched(rfq), { topic: 'suppliers', supplierIds: [] }], async (s) => {
    const rfq = await getRfq(ctx, id, s);
    if (rfq.status !== 'award_pending' || !rfq.award) throw conflict('nothing_to_approve', 'There is no award waiting for approval.');
    if (!approve) return move(ctx, s, actor, rfq, 'closed', 'award.rejected', { award: null, approvalDueAt: null, rejectionReason: reason }, { reason });
    // The award and every winner's new state are saved together or not at all.
    for (const winner of rfq.award.splits) {
      const supplier = await ctx.store.c.suppliers.findOne({ _id: winner.supplierId }, { session: s });
      if (supplier?.state === 'blocked') throw conflict('winner_blocked', `${winner.name} has been blocked and cannot win business.`);
      if (supplier?.state === 'approved') await moveSupplier(ctx, s, actor, winner.supplierId, 'active', `Won business on ${rfq.code}`);
    }
    return move(ctx, s, actor, rfq, 'awarded', 'award.approved', { award: { ...rfq.award, decidedBy: ref(actor) }, approvalDueAt: null },
      { splits: rfq.award.splits.map(({ name, share }) => ({ name, share })) });
  });
}
