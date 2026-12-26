import { ObjectId } from 'mongodb';
import { audit, change, type Change, type Ctx, SYSTEM } from '../context.js';
import type { Rfq } from '../db.js';
import { closeRfq, getRfq } from './rfqs.js';

/**
 * Does everything that is due at the current portal time. It looks at stored dates instead of setting timers,
 * so nothing is lost in a restart, a clock jump is handled in one pass, and running it twice changes nothing.
 */
export async function sweep(ctx: Ctx): Promise<void> {
  const now = ctx.clock.now();
  const { rfqs } = ctx.store.c;
  const signal = (rfq: Rfq): Change[] => {
    const supplierIds = rfq.bidList.map((b) => b.supplierId.toHexString());
    return [{ topic: 'rfqs', rfqId: rfq._id.toHexString(), supplierIds }, { topic: 'notifications', supplierIds }];
  };

  for (const { _id } of await rfqs.find({ status: 'sent', reminderSentAt: null, reminderAt: { $lte: now }, deadline: { $gt: now } }).project<{ _id: ObjectId }>({ _id: 1 }).toArray()) {
    await change(ctx, signal, async (s) => {
      const claimed = await rfqs.findOneAndUpdate({ _id, status: 'sent', reminderSentAt: null }, { $set: { reminderSentAt: now } }, { session: s, returnDocument: 'after' });
      if (!claimed) return getRfq(ctx, _id, s);
      const waiting = await ctx.store.c.invitations.find({ rfqId: _id, quoteCount: 0 }, { session: s }).toArray();
      if (waiting.length) {
        await ctx.store.c.notifications.insertMany(waiting.map((i) => ({
          _id: new ObjectId(), supplierId: i.supplierId, role: null, type: 'deadline_reminder', rfqId: _id, at: now,
          message: `Reminder: ${claimed.code} closes in less than 24 hours and we have not received your quote.`,
        })), { session: s });
      }
      const names = waiting.map((i) => claimed.bidList.find((b) => b.supplierId.equals(i.supplierId))?.name);
      await audit(ctx, s, { actor: SYSTEM, action: 'rfq.reminder_sent', entity: { type: 'rfq', id: _id, label: claimed.code }, data: { to: names } });
      return claimed;
    });
  }

  for (const { _id } of await rfqs.find({ status: 'sent', deadline: { $lte: now } }).project<{ _id: ObjectId }>({ _id: 1 }).toArray()) {
    await change(ctx, signal, async (s) => {
      const rfq = await getRfq(ctx, _id, s);
      return rfq.status === 'sent' ? closeRfq(ctx, s, SYSTEM, rfq) : rfq;
    });
  }

  for (const { _id } of await rfqs.find({ status: { $in: ['pending_approval', 'award_pending'] }, approvalDueAt: { $lte: now }, escalatedAt: null }).project<{ _id: ObjectId }>({ _id: 1 }).toArray()) {
    await change(ctx, [{ topic: 'rfqs', rfqId: _id.toHexString(), supplierIds: [] }, { topic: 'notifications', supplierIds: [] }], async (s) => {
      const claimed = await rfqs.findOneAndUpdate({ _id, status: { $in: ['pending_approval', 'award_pending'] }, escalatedAt: null }, { $set: { escalatedAt: now } }, { session: s, returnDocument: 'after' });
      if (!claimed) return;
      const what = claimed.status === 'award_pending' ? 'award' : 'bid list';
      await ctx.store.c.notifications.insertOne({ _id: new ObjectId(), supplierId: null, role: 'manager', type: 'approval_overdue', rfqId: _id, at: now, message: `Overdue: the ${what} for ${claimed.code} has waited more than ${ctx.config.approvalHours} hours for approval.` }, { session: s });
      await audit(ctx, s, { actor: SYSTEM, action: 'approval.escalated', entity: { type: 'rfq', id: _id, label: claimed.code }, data: { waitingFor: what, dueAt: claimed.approvalDueAt } });
    });
  }
}
