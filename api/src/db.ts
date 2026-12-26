import { GridFSBucket, MongoClient, type ClientSession, type Collection, type Db, type ObjectId } from 'mongodb';
import type { AuditEntry } from './domain/audit.js';
import type { CostLine, CurrencyCell } from './domain/costs.js';
import type { RfqState } from './domain/rfqState.js';
import type { SupplierState } from './domain/supplierState.js';

export type Role = 'buyer' | 'manager' | 'supplier';
export interface PersonRef { id: string; name: string }

export interface User { _id: ObjectId; email: string; name: string; role: Role; supplierId: ObjectId | null; passwordHash: string }
export interface Supplier { _id: ObjectId; name: string; country: string; state: SupplierState; stateChangedAt: Date }
export interface PartItem { itemNumber: string; name: string; modelNode: string | null }
export interface Part {
  _id: ObjectId; partNumber: string; name: string; description: string; items: PartItem[];
  model: { file: string; bytes: number; attribution: string };
}
export interface BidEntry { supplierId: ObjectId; name: string }
export interface Award { splits: { supplierId: ObjectId; name: string; share: number }[]; reason: string; recommendedBy: PersonRef; decidedBy: PersonRef | null }
export interface Rfq {
  _id: ObjectId; code: string; title: string; partId: ObjectId; partNumber: string; quantity: number; currency: string;
  items: PartItem[]; status: RfqState; bidList: BidEntry[]; responseDays: number;
  createdBy: PersonRef; createdAt: Date; approvedBy: PersonRef | null; rejectionReason: string | null;
  approvalDueAt: Date | null; escalatedAt: Date | null;
  sentAt: Date | null; deadline: Date | null; reminderAt: Date | null; reminderSentAt: Date | null; closedAt: Date | null;
  award: Award | null;
}
export interface Invitation { _id: ObjectId; rfqId: ObjectId; supplierId: ObjectId; invitedAt: Date; quoteCount: number }
export type QuoteStatus = 'queued' | 'reading' | 'to_confirm' | 'confirmed' | 'failed';
export interface QuoteVersion {
  _id: ObjectId; rfqId: ObjectId; supplierId: ObjectId; version: number; status: QuoteStatus; statusNote: string | null;
  file: { id: ObjectId; name: string; size: number; sha256: string };
  submittedBy: PersonRef; submittedAt: Date;
  currency: CurrencyCell | null; lines: CostLine[]; notes: string[]; openCount: number;
  confirmedBy: PersonRef | null; confirmedAt: Date | null;
  /** Goes up on every buyer edit, so two buyers cannot overwrite each other. */
  rev: number;
}
export interface Anchor { node: string; position: [number, number, number]; normal: [number, number, number] }
export interface Comment {
  _id: ObjectId; rfqId: ObjectId; supplierId: ObjectId; parentId: ObjectId | null; anchor: Anchor | null;
  body: string; author: PersonRef & { role: Role }; createdAt: Date;
}
export interface Job {
  _id: ObjectId; type: 'extract'; versionId: ObjectId; status: 'queued' | 'running' | 'done' | 'failed';
  attempts: number; runAt: Date; lockedUntil: Date | null; lastError: string | null;
}
export interface Notification {
  _id: ObjectId; supplierId: ObjectId | null; role: 'buyer' | 'manager' | null; type: string; message: string; rfqId: ObjectId; at: Date;
}
export interface Setting { _id: string; offsetMs?: number; seq?: number; lastHash?: string }

export interface Collections {
  users: Collection<User>; suppliers: Collection<Supplier>; parts: Collection<Part>; rfqs: Collection<Rfq>;
  invitations: Collection<Invitation>; quoteVersions: Collection<QuoteVersion>; comments: Collection<Comment>;
  jobs: Collection<Job>; notifications: Collection<Notification>; audit: Collection<AuditEntry>; settings: Collection<Setting>;
}

export interface Store { client: MongoClient; db: Db; c: Collections; files: GridFSBucket }

const NAMES = ['users', 'suppliers', 'parts', 'rfqs', 'invitations', 'quoteVersions', 'comments', 'jobs', 'notifications', 'audit', 'settings'] as const;

export async function openStore(url: string, dbName: string): Promise<Store> {
  const client = await new MongoClient(url, { serverSelectionTimeoutMS: 30_000 }).connect();
  const db = client.db(dbName);
  const existing = new Set((await db.listCollections({}, { nameOnly: true }).toArray()).map((x) => x.name));
  for (const name of NAMES) if (!existing.has(name)) await db.createCollection(name);
  const c = Object.fromEntries(NAMES.map((n) => [n, db.collection(n)])) as unknown as Collections;
  await Promise.all([
    c.users.createIndex({ email: 1 }, { unique: true }),
    c.rfqs.createIndex({ code: 1 }, { unique: true }),
    c.rfqs.createIndex({ status: 1, deadline: 1 }),
    c.invitations.createIndex({ supplierId: 1, rfqId: 1 }, { unique: true }),
    c.quoteVersions.createIndex({ rfqId: 1, supplierId: 1, version: -1 }, { unique: true }),
    c.comments.createIndex({ rfqId: 1, supplierId: 1, createdAt: 1 }),
    c.jobs.createIndex({ status: 1, runAt: 1 }),
    c.notifications.createIndex({ supplierId: 1, at: -1 }),
    c.audit.createIndex({ seq: 1 }, { unique: true }),
  ]);
  return { client, db, c, files: new GridFSBucket(db, { bucketName: 'workbooks' }) };
}

/** Runs a unit of work in one transaction. MongoDB retries it if another transaction got there first. */
export function inTransaction<T>(store: Store, work: (session: ClientSession) => Promise<T>): Promise<T> {
  return store.client.withSession((session) => session.withTransaction(() => work(session)));
}
