import { statSync } from 'node:fs';
import path from 'node:path';
import { ObjectId } from 'mongodb';
import { audit, type Ctx, SYSTEM } from './context.js';
import { inTransaction, type Role, type Supplier, type User } from './db.js';
import type { SupplierState } from './domain/supplierState.js';
import { hashPassword } from './http/auth.js';

export const DEMO_PASSWORD = 'demo1234';

/** People, suppliers and one part. Runs once: if there are users already, it does nothing. */
export async function seed(ctx: Ctx): Promise<void> {
  const { c } = ctx.store;
  if (await c.users.countDocuments({}, { limit: 1 })) return;
  const at = ctx.clock.now();
  const supplier = (name: string, country: string, state: SupplierState): Supplier => ({ _id: new ObjectId(), name, country, state, stateChangedAt: at });
  const candidate = supplier('Hanseong Panels', 'South Korea', 'candidate');
  const approved = supplier('Nordform Components', 'Sweden', 'approved');
  const active = supplier('Sahyadri Auto Systems', 'India', 'active');
  const blocked = supplier('Delta Pressworks', 'Italy', 'blocked');

  const user = (email: string, name: string, role: Role, supplierId: ObjectId | null = null): User => ({ _id: new ObjectId(), email, name, role, supplierId, passwordHash: hashPassword(DEMO_PASSWORD) });
  const file = 'car-concept.glb';
  await inTransaction(ctx.store, async (session) => {
    await c.suppliers.insertMany([candidate, approved, active, blocked], { session });
    await c.users.insertMany([
      user('buyer@portal.test', 'Bea Buyer', 'buyer'),
      user('manager@portal.test', 'Max Manager', 'manager'),
      user('candidate@portal.test', 'Hana (Hanseong Panels)', 'supplier', candidate._id),
      user('approved@portal.test', 'Nils (Nordform)', 'supplier', approved._id),
      user('active@portal.test', 'Asha (Sahyadri)', 'supplier', active._id),
      user('blocked@portal.test', 'Dario (Delta)', 'supplier', blocked._id),
    ], { session });
    await c.parts.insertOne({
      _id: new ObjectId(), partNumber: 'CC-4100', name: 'Body closures set', description: 'Both front doors and the bonnet, shown on the vehicle.',
      items: [
        { itemNumber: 'CC-4110', name: 'Front door, left', modelNode: 'BodyDoorLColor1' },
        { itemNumber: 'CC-4120', name: 'Front door, right', modelNode: 'BodyDoorRColor1' },
        { itemNumber: 'CC-4130', name: 'Bonnet', modelNode: 'BodyHood' },
      ],
      model: {
        file, bytes: statSync(path.join(ctx.config.assetsDir, 'models', file)).size,
        attribution: '"Car Concept" by Eric Chadwick and others, Khronos glTF Sample Assets, CC BY 4.0. Optimised for this portal.',
      },
    }, { session });
    for (const s of [candidate, approved, active, blocked]) {
      await audit(ctx, session, { actor: SYSTEM, action: 'supplier.seeded', entity: { type: 'supplier', id: s._id, label: s.name }, data: { state: s.state } });
    }
  });
}
