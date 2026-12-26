import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Router } from 'express';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { attachLive } from '../src/http/live.js';
import { staffRoutes } from '../src/http/staff.js';
import { supplierRoutes } from '../src/http/supplier.js';
import { openPortal, type Portal, XLSX } from './portal.js';

/*
 * Nordform ("approved") has an RFQ, a quote, a file and a comment thread.
 * Sahyadri ("active") is the attacker: a real, signed-in supplier that was not invited to that RFQ.
 * A second RFQ has both suppliers, to check what they can see of each other.
 */
let p: Portal;
let secret: { rfq: string; file: string; comment: string };
let shared: string;
const anchor = { node: 'BodyHood', position: [0, 1, 0], normal: [0, 1, 0] };

beforeAll(async () => {
  p = await openPortal();
  const rfq = await p.sentRfq(p.supplierId.approved);
  const quote = (await p.upload(p.approved, rfq, 'secret-costs.xlsx').expect(202)).body;
  const comment = (await p.approved.post(`/api/supplier/rfqs/${rfq}/comments`).send({ body: 'SECRET: hinge needs 2 mm more', anchor }).expect(201)).body;
  secret = { rfq, file: quote.file.id, comment: comment._id };
  shared = await p.sentRfq(p.supplierId.approved, p.supplierId.active);
  await p.upload(p.approved, shared, 'secret-costs.xlsx').expect(202);
  await p.approved.post(`/api/supplier/rfqs/${shared}/comments`).send({ body: 'SECRET thread', anchor }).expect(201);
  await p.work();
});
afterAll(() => p.close());

const routesOf = (router: Router) => (router as unknown as { stack: { route?: { path: string; methods: Record<string, boolean> } }[] }).stack
  .flatMap((l) => (l.route ? Object.keys(l.route.methods).map((m) => `${m.toUpperCase()} ${l.route!.path}`) : []));

describe('a supplier using another supplier\'s ids', () => {
  const attacks: Record<string, () => request.Test> = {
    'GET /rfqs/:id': () => p.active.get(`/api/supplier/rfqs/${secret.rfq}`),
    'GET /rfqs/:id/model': () => p.active.get(`/api/supplier/rfqs/${secret.rfq}/model`),
    'GET /rfqs/:id/template': () => p.active.get(`/api/supplier/rfqs/${secret.rfq}/template`),
    'GET /rfqs/:id/quotes': () => p.active.get(`/api/supplier/rfqs/${secret.rfq}/quotes`),
    'POST /rfqs/:id/quotes': () => p.active.post(`/api/supplier/rfqs/${secret.rfq}/quotes`).attach('file', XLSX, 'a.xlsx'),
    'GET /files/:id': () => p.active.get(`/api/supplier/files/${secret.file}`),
    'GET /rfqs/:id/comments': () => p.active.get(`/api/supplier/rfqs/${secret.rfq}/comments`),
    'POST /rfqs/:id/comments': () => p.active.post(`/api/supplier/rfqs/${secret.rfq}/comments`).send({ body: 'hello', anchor }),
  };
  it('covers every supplier route that takes an id, so a new route cannot be forgotten', () => {
    expect(routesOf(supplierRoutes(p.ctx)).filter((r) => r.includes(':')).sort()).toEqual(Object.keys(attacks).sort());
  });
  it.each(Object.keys(attacks))('%s gives the same answer as an id that does not exist', async (name) => {
    const res = await attacks[name]!();
    expect(res.status).toBe(404);
    expect(JSON.stringify(res.body)).not.toContain('SECRET');
  });
});

describe('a supplier using staff routes', () => {
  it('is refused on every one of them', async () => {
    const routes = routesOf(staffRoutes(p.ctx));
    expect(routes.length).toBeGreaterThan(20);
    for (const route of routes) {
      const [method, path] = route.split(' ') as [string, string];
      const url = `/api/staff${path.replace(':supplierId', p.supplierId.approved).replace(':id', secret.rfq)}`;
      const res = await p.active[method.toLowerCase() as 'get' | 'post' | 'put'](url).send(method === 'GET' ? undefined : {});
      expect([route, res.status]).toEqual([route, 403]);
    }
  });
  it('is refused without signing in, and with a forged session', async () => {
    await request(p.app).get('/api/supplier/rfqs').expect(401);
    const { id: sub } = (await p.buyer.get('/api/me').expect(200)).body; // a real user, so only the signature is wrong
    for (const token of [jwt.sign({ sub }, 'another-secret'), jwt.sign({ sub }, null, { algorithm: 'none' })]) {
      await request(p.app).get('/api/staff/rfqs').set('Cookie', `portal_session=${token}`).expect(401);
    }
  });
});

describe('two suppliers on the same RFQ', () => {
  it('see only their own quotes, files and comments', async () => {
    expect((await p.active.get(`/api/supplier/rfqs/${shared}/quotes`).expect(200)).body).toEqual([]);
    expect((await p.active.get(`/api/supplier/rfqs/${shared}/comments`).expect(200)).body).toEqual([]);
    expect((await p.approved.get(`/api/supplier/rfqs/${shared}/quotes`)).body).toHaveLength(1);
  });
  it('are not told who else was invited', async () => {
    for (const path of ['/rfqs', `/rfqs/${shared}`, '/notifications']) {
      expect(JSON.stringify((await p.active.get(`/api/supplier${path}`).expect(200)).body)).not.toMatch(/Nordform|bidList|approvedBy/);
    }
  });
  it('cannot pass a supplier id in the body or the query', async () => {
    const other = p.supplierId.approved;
    const { body } = await p.active.post(`/api/supplier/rfqs/${shared}/comments?supplierId=${other}`).send({ body: 'planted', anchor, supplierId: other }).expect(201);
    expect(body.supplierId).toBe(p.supplierId.active);
    expect((await p.active.get(`/api/supplier/rfqs/${shared}/comments?supplierId=${other}`)).body).toHaveLength(1);
  });
  it('cannot reply inside the other thread', () => p.active.post(`/api/supplier/rfqs/${shared}/comments`).send({ body: 'x', parentId: secret.comment }).expect(404));
  it('are kept apart for the buyer as well', async () => {
    const thread = async (id: string) => (await p.buyer.get(`/api/staff/rfqs/${shared}/suppliers/${id}/comments`).expect(200)).body.map((c: { body: string }) => c.body);
    expect(await thread(p.supplierId.approved)).toEqual(['SECRET thread']);
    expect(await thread(p.supplierId.active)).toEqual(['planted']);
  });
  it('do not see the buyer\'s own notes on their figures', async () => {
    const [quote] = (await p.approved.get(`/api/supplier/rfqs/${shared}/quotes`)).body;
    expect(Object.keys(quote.lines[0].cells.total)).toEqual(['original', 'flags']);
  });
  it('do not see a doubt that comes from the buyer\'s own correction', async () => {
    const rfq = await p.sentRfq(p.supplierId.approved);
    await p.upload(p.approved, rfq).expect(202);
    await p.work();
    const [quote] = (await p.buyer.get(`/api/staff/rfqs/${rfq}/quotes`)).body;
    const { body } = await p.buyer.post(`/api/staff/quotes/${quote._id}/figures`).send({ target: 'cell', itemNumber: 'CC-4110', field: 'overhead', action: 'corrected', value: 12, rev: quote.rev }).expect(200);
    expect(body.lines[0].cells.total.flags).toHaveLength(1);
    const [own] = (await p.approved.get(`/api/supplier/rfqs/${rfq}/quotes`)).body;
    expect(own.lines[0].cells.total).toEqual({ original: 60, flags: [] });
  });
});

describe('a blocked supplier', () => {
  it('can read its invitation but cannot send a quote or a comment', async () => {
    const q = await openPortal();
    const rfq = await q.sentRfq(q.supplierId.approved);
    await q.manager.post(`/api/staff/suppliers/${q.supplierId.approved}/state`).send({ to: 'blocked', reason: 'Audit failed' }).expect(200);
    await q.approved.get(`/api/supplier/rfqs/${rfq}`).expect(200);
    await q.upload(q.approved, rfq).expect(403);
    await q.approved.post(`/api/supplier/rfqs/${rfq}/comments`).send({ body: 'x', anchor }).expect(403);
    await q.close();
  });
});

describe('live updates', () => {
  let server: Server;
  let base: string;
  beforeAll(async () => {
    server = createServer(p.app);
    attachLive(p.ctx, server);
    await new Promise<void>((ok) => server.listen(0, ok));
    base = `127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => { server.closeAllConnections(); server.close(); });
  const cookie = async (who: string) => (await request(p.app).post('/api/login').send({ email: `${who}@portal.test`, password: 'demo1234' })).headers['set-cookie']![0]!.split(';')[0]!;
  const listen = async (who: string) => {
    const seen: string[] = [];
    const ws = new WebSocket(`ws://${base}/api/live`, { headers: { cookie: await cookie(who) } });
    ws.on('message', (m) => seen.push(String(m)));
    await new Promise((ok, no) => ws.on('open', ok).on('error', no));
    return { seen, ws };
  };

  it('tell the right supplier and the buyer, and nobody else', async () => {
    const [owner, other, buyer] = [await listen('approved'), await listen('active'), await listen('buyer')];
    await p.approved.post(`/api/supplier/rfqs/${shared}/comments`).send({ body: 'one more', anchor }).expect(201);
    await new Promise((ok) => setTimeout(ok, 200));
    const signal = JSON.stringify({ topic: 'comments', rfqId: shared });
    expect(owner.seen).toEqual([signal]);
    expect(buyer.seen).toContain(signal);
    expect(other.seen).toEqual([]);
    for (const x of [owner, other, buyer]) x.ws.close();
  });
  it('refuse a connection without a session or from another website', async () => {
    const refused = (options: object) => new Promise((ok) => new WebSocket(`ws://${base}/api/live`, options).on('error', (e) => ok(e.message)));
    expect(await refused({})).toContain('401');
    expect(await refused({ headers: { cookie: await cookie('approved'), origin: 'https://evil.example' } })).toContain('401');
  });
});
