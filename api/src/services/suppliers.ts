import type { ClientSession, ObjectId } from 'mongodb';
import { type Actor, audit, change, type Ctx } from '../context.js';
import type { Supplier } from '../db.js';
import { conflict, notFound } from '../domain/errors.js';
import { assertSupplierTransition, type SupplierState } from '../domain/supplierState.js';

/** The only place in the code that writes a supplier's state. */
export async function moveSupplier(ctx: Ctx, s: ClientSession, actor: Actor, id: ObjectId, to: SupplierState, reason: string): Promise<Supplier> {
  const { suppliers } = ctx.store.c;
  const supplier = await suppliers.findOne({ _id: id }, { session: s });
  if (!supplier) throw notFound('Supplier');
  assertSupplierTransition(supplier.state, to);
  const saved = await suppliers.updateOne({ _id: id, state: supplier.state }, { $set: { state: to, stateChangedAt: ctx.clock.now() } }, { session: s });
  if (!saved.matchedCount) throw conflict('changed_meanwhile', 'This supplier was changed by someone else. Reload and try again.');
  await audit(ctx, s, {
    actor, action: 'supplier.state_changed', entity: { type: 'supplier', id, label: supplier.name },
    data: { from: supplier.state, to, reason },
  });
  return { ...supplier, state: to };
}

export const changeSupplierState = (ctx: Ctx, actor: Actor, id: ObjectId, to: SupplierState, reason: string) =>
  change(ctx, [{ topic: 'suppliers', supplierIds: [id.toHexString()] }], (s) => moveSupplier(ctx, s, actor, id, to, reason));
