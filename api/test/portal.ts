import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { inject } from 'vitest';
import { config } from '../src/config.js';
import { COST_FIELDS, type Flag } from '../src/domain/costs.js';
import { createApp } from '../src/http/app.js';
import { DEMO_PASSWORD, seed } from '../src/seed.js';
import { createContext } from '../src/server.js';
import { type Extraction, type ReadWorkbook, runNextJob } from '../src/services/extraction.js';
import { sweep } from '../src/services/sweep.js';

export const XLSX = Buffer.from('PK pretend workbook');
const ITEMS = ['CC-4110', 'CC-4120', 'CC-4130'];

/** A reading with no doubts: six parts of 10 and a total of 60. Flags can be added per cell. */
export function reading(change: (cells: Extraction['lines'][number]['cells'], item: string) => void = () => {}, currencyFlags: Flag[] = []): Extraction {
  return {
    currency: { value: currencyFlags.length ? 'USD' : 'EUR', source: 'B3', flags: currencyFlags },
    lines: ITEMS.map((itemNumber) => {
      const cells = Object.fromEntries(COST_FIELDS.map((f) => [f, { value: f === 'total' ? 60 : 10, raw: 'x', source: 'A1', confidence: 1, flags: [] as Flag[] }])) as Extraction['lines'][number]['cells'];
      change(cells, itemNumber);
      return { itemNumber, cells };
    }),
    notes: [],
  };
}

export async function openPortal() {
  const ctx = await createContext({ ...config, mongoUrl: inject('mongoUrl'), dbName: `test_${randomUUID().slice(0, 8)}` });
  await seed(ctx);
  const app = createApp(ctx);
  const signIn = async (who: string) => {
    const agent = request.agent(app);
    await agent.post('/api/login').send({ email: `${who}@portal.test`, password: DEMO_PASSWORD }).expect(200);
    return agent;
  };
  const [buyer, manager, approved, active, candidate, blocked] = await Promise.all(['buyer', 'manager', 'approved', 'active', 'candidate', 'blocked'].map(signIn)) as [Agent, Agent, Agent, Agent, Agent, Agent];
  const list = (await buyer.get('/api/staff/suppliers').expect(200)).body as { _id: string; state: string }[];
  const supplierId = Object.fromEntries(list.map((s) => [s.state, s._id])) as Record<'candidate' | 'approved' | 'active' | 'blocked', string>;
  const partId = (await buyer.get('/api/staff/parts')).body[0]._id as string;

  const draft = (supplierIds: string[], extra = {}) => buyer.post('/api/staff/rfqs').send({ partId, quantity: 500, currency: 'EUR', supplierIds, ...extra });
  /** An RFQ that has been approved and sent to these suppliers. */
  const sentRfq = async (...supplierIds: string[]) => {
    const { body } = await draft(supplierIds, { submit: true }).expect(201);
    await manager.post(`/api/staff/rfqs/${body._id}/approve`).expect(200);
    await buyer.post(`/api/staff/rfqs/${body._id}/send`).expect(200);
    return body._id as string;
  };
  const upload = (who: Agent, rfqId: string, name = 'costs.xlsx') => who.post(`/api/supplier/rfqs/${rfqId}/quotes`).attach('file', XLSX, name);
  const work = async (read: ReadWorkbook = async () => reading()) => { while (await runNextJob(ctx, read)); };
  const wait = async (hours: number) => {
    await manager.post('/api/staff/clock/advance').send({ hours }).expect(200);
    await sweep(ctx);
  };
  const auditActions = async () => (await ctx.store.c.audit.find().sort({ seq: 1 }).toArray()).map((a) => a.action);
  return {
    ctx, app, buyer, manager, approved, active, candidate, blocked, supplierId, partId, draft, sentRfq, upload, work, wait, auditActions,
    close: async () => { await ctx.store.db.dropDatabase(); await ctx.store.client.close(); },
  };
}
export type Agent = ReturnType<typeof request.agent>;
export type Portal = Awaited<ReturnType<typeof openPortal>>;
