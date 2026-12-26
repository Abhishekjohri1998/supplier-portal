import { ObjectId } from 'mongodb';
import { type Actor, audit, change, type Ctx } from '../context.js';
import type { Anchor, Comment } from '../db.js';
import { invalid, notFound } from '../domain/errors.js';
import { requireInvitation } from './quotes.js';

/** A thread belongs to one RFQ and one supplier. Both are required, so nobody can list "all comments". */
export async function listComments(ctx: Ctx, rfqId: ObjectId, supplierId: ObjectId): Promise<Comment[]> {
  await requireInvitation(ctx, supplierId, rfqId);
  return ctx.store.c.comments.find({ rfqId, supplierId }).sort({ createdAt: 1 }).toArray();
}

export async function addComment(ctx: Ctx, actor: Actor, rfqId: ObjectId, supplierId: ObjectId, input: { body: string; anchor: Anchor | null; parentId: ObjectId | null }): Promise<Comment> {
  await requireInvitation(ctx, supplierId, rfqId);
  if (!input.parentId === !input.anchor) throw invalid('bad_comment', 'A comment needs a point on the model, or a comment to reply to.');
  const signal = [{ topic: 'comments' as const, rfqId: rfqId.toHexString(), supplierIds: [supplierId.toHexString()] }];
  return change(ctx, signal, async (s) => {
    const { comments, rfqs } = ctx.store.c;
    if (input.parentId && !(await comments.findOne({ _id: input.parentId, rfqId, supplierId, parentId: null }, { session: s }))) throw notFound('Comment');
    const comment: Comment = {
      _id: new ObjectId(), rfqId, supplierId, parentId: input.parentId, anchor: input.anchor, body: input.body,
      author: { id: actor.id, name: actor.name, role: actor.role as Comment['author']['role'] }, createdAt: ctx.clock.now(),
    };
    await comments.insertOne(comment, { session: s });
    const rfq = await rfqs.findOne({ _id: rfqId }, { session: s });
    await audit(ctx, s, { actor, action: 'comment.added', entity: { type: 'comment', id: comment._id, label: rfq!.code }, data: { node: input.anchor?.node, reply: !!input.parentId } });
    return comment;
  });
}
