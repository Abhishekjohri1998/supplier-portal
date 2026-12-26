import { EventEmitter } from 'node:events';
import type { ClientSession, ObjectId } from 'mongodb';
import type { Config } from './config.js';
import { type Role, type Store, inTransaction } from './db.js';
import { GENESIS, sealEntry } from './domain/audit.js';

export interface Actor { id: string; name: string; role: Role | 'system'; supplierId: ObjectId | null }
export const SYSTEM: Actor = { id: 'system', name: 'System', role: 'system', supplierId: null };
export const ref = (a: Actor) => ({ id: a.id, name: a.name });

/** Tells open screens what to read again. It never carries data, so it cannot leak any. */
export interface Change { topic: 'rfqs' | 'quotes' | 'comments' | 'suppliers' | 'clock' | 'audit' | 'notifications'; rfqId?: string; supplierIds: string[] }

/** Portal time. Moves with real time plus an offset that testers can push forward. */
export class Clock {
  private offsetMs = 0;
  constructor(private readonly store: Store) {}
  async load() {
    this.offsetMs = (await this.store.c.settings.findOne({ _id: 'clock' }))?.offsetMs ?? 0;
  }
  now = () => new Date(Date.now() + this.offsetMs);
  async advance(ms: number) {
    await this.store.c.settings.updateOne({ _id: 'clock' }, { $inc: { offsetMs: ms } }, { upsert: true });
    await this.load();
  }
  get offset() {
    return this.offsetMs;
  }
}

export interface Ctx { store: Store; clock: Clock; config: Config; events: EventEmitter }

export interface AuditInput {
  actor: Actor;
  action: string;
  entity: { type: string; id: ObjectId; label: string };
  data?: Record<string, unknown>;
}

/**
 * Adds one entry to the chain. It must run inside the transaction that makes the change:
 * either both are saved or neither is. The counter document puts concurrent writers in order.
 */
export async function audit(ctx: Ctx, session: ClientSession, input: AuditInput): Promise<void> {
  const { settings, audit: log } = ctx.store.c;
  const head = await settings.findOneAndUpdate({ _id: 'audit' }, { $inc: { seq: 1 } }, { upsert: true, returnDocument: 'after', session });
  const entry = sealEntry(
    {
      seq: head!.seq!,
      at: ctx.clock.now(),
      recordedAt: new Date(),
      actor: { id: input.actor.id, name: input.actor.name, role: input.actor.role },
      action: input.action,
      entity: { ...input.entity, id: input.entity.id.toHexString() },
      data: input.data ?? {},
    },
    head!.lastHash ?? GENESIS,
  );
  await log.insertOne(entry, { session });
  await settings.updateOne({ _id: 'audit' }, { $set: { lastHash: entry.hash } }, { session });
}

/** One transaction, then one signal to open screens after it has been saved. */
export async function change<T>(ctx: Ctx, signal: Change[] | ((result: T) => Change[]), work: (s: ClientSession) => Promise<T>): Promise<T> {
  const result = await inTransaction(ctx.store, work);
  const list = typeof signal === 'function' ? signal(result) : signal;
  for (const item of [...list, { topic: 'audit', supplierIds: [] } satisfies Change]) ctx.events.emit('change', item);
  return result;
}
