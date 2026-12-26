import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { UnreadableWorkbook } from '../src/services/extraction.js';
import { openPortal, type Portal, reading } from './portal.js';

let p: Portal;
beforeAll(async () => { p = await openPortal(); });
afterAll(() => p.close());

describe('supplier state over the API', () => {
  it('rejects an illegal move with a clear error and leaves no trace', async () => {
    const before = await p.auditActions();
    const res = await p.manager.post(`/api/staff/suppliers/${p.supplierId.candidate}/state`).send({ to: 'active' }).expect(409);
    expect(res.body).toEqual({ code: 'illegal_supplier_transition', message: 'A supplier cannot go from candidate to active. It can only become: approved, blocked.' });
    expect(await p.auditActions()).toEqual(before);
  });
  it('does not let a buyer approve a supplier', () => p.buyer.post(`/api/staff/suppliers/${p.supplierId.candidate}/state`).send({ to: 'approved' }).expect(403));
});

describe('bid list rule', () => {
  it.each(['candidate', 'blocked'] as const)('refuses a %s supplier', async (state) => {
    const res = await p.draft([p.supplierId.approved, p.supplierId[state]]).expect(422);
    expect(res.body.code).toBe('supplier_not_eligible');
    const { body } = await p.draft([p.supplierId.approved]).expect(201);
    await p.buyer.put(`/api/staff/rfqs/${body._id}/bid-list`).send({ supplierIds: [p.supplierId[state]] }).expect(422);
  });
  it('checks again when sending, in case a supplier was blocked after approval', async () => {
    const q = await openPortal();
    const { body } = await q.draft([q.supplierId.approved, q.supplierId.active], { submit: true });
    await q.manager.post(`/api/staff/rfqs/${body._id}/approve`).expect(200);
    await q.manager.post(`/api/staff/suppliers/${q.supplierId.approved}/state`).send({ to: 'blocked' }).expect(200);
    expect((await q.buyer.post(`/api/staff/rfqs/${body._id}/send`).expect(422)).body.code).toBe('supplier_not_eligible');
    await q.buyer.put(`/api/staff/rfqs/${body._id}/bid-list`).send({ supplierIds: [q.supplierId.active] }).expect(200);
    await q.buyer.post(`/api/staff/rfqs/${body._id}/send`).expect(409); // a changed list needs approval again
    await q.close();
  });
});

describe('RFQ life cycle', () => {
  it('cannot skip approval, and the buyer cannot approve', async () => {
    const { body } = await p.draft([p.supplierId.approved]).expect(201);
    await p.buyer.post(`/api/staff/rfqs/${body._id}/send`).expect(409);
    await p.buyer.post(`/api/staff/rfqs/${body._id}/submit`).expect(200);
    await p.buyer.post(`/api/staff/rfqs/${body._id}/send`).expect(409);
    await p.buyer.post(`/api/staff/rfqs/${body._id}/approve`).expect(403);
    await p.manager.post(`/api/staff/rfqs/${body._id}/reject`).send({ reason: 'Add a second bidder' }).expect(200);
    expect((await p.buyer.get(`/api/staff/rfqs/${body._id}`)).body).toMatchObject({ status: 'draft', rejectionReason: 'Add a second bidder' });
  });
  it('sends only once when two people press Send together', async () => {
    const { body } = await p.draft([p.supplierId.active], { submit: true });
    await p.manager.post(`/api/staff/rfqs/${body._id}/approve`).expect(200);
    const results = await Promise.all([1, 2, 3].map(() => p.buyer.post(`/api/staff/rfqs/${body._id}/send`)));
    expect(results.map((r) => r.status).sort()).toEqual([200, 409, 409]);
    expect(await p.ctx.store.c.invitations.countDocuments({ rfqId: { $eq: (await p.ctx.store.c.rfqs.findOne({ code: body.code }))!._id } })).toBe(1);
  });
});

describe('quotes', () => {
  it('keeps every version, also when two arrive at once', async () => {
    const rfq = await p.sentRfq(p.supplierId.approved);
    await Promise.all([p.upload(p.approved, rfq, 'one.xlsx').expect(202), p.upload(p.approved, rfq, 'two.xlsx').expect(202)]);
    await p.upload(p.approved, rfq, 'três.xlsx').expect(202);
    await p.work();
    const { body } = await p.approved.get(`/api/supplier/rfqs/${rfq}/quotes`).expect(200);
    expect(body.map((v: { version: number }) => v.version)).toEqual([3, 2, 1]);
    expect(body[0].file.name).toBe('três.xlsx');
  });
  it('refuses a file that is not a workbook', async () => {
    const rfq = await p.sentRfq(p.supplierId.approved);
    await p.approved.post(`/api/supplier/rfqs/${rfq}/quotes`).attach('file', Buffer.from('%PDF-1.7'), 'costs.xlsx').expect(415);
    await p.upload(p.approved, rfq, 'costs.pdf').expect(415);
  });
  it('takes a flagged quote through correction to confirmation', async () => {
    const rfq = await p.sentRfq(p.supplierId.approved);
    await p.upload(p.approved, rfq).expect(202);
    await p.work(async () => reading((cells, item) => {
      if (item === 'CC-4110') cells.overhead = { value: null, raw: null, source: 'E7', confidence: 0, flags: [{ code: 'missing', message: 'This figure is missing.', suggestion: 10 }] };
    }, [{ code: 'currency_mismatch', message: 'USD' }]));
    let quote = (await p.buyer.get(`/api/staff/rfqs/${rfq}/quotes`)).body[0];
    expect(quote).toMatchObject({ status: 'to_confirm', openCount: 2 });
    await p.buyer.post(`/api/staff/quotes/${quote._id}/confirm`).send({ rev: quote.rev }).expect(422);
    const fix = { target: 'cell', itemNumber: 'CC-4110', field: 'overhead', action: 'corrected', value: 10 };
    await p.manager.post(`/api/staff/quotes/${quote._id}/figures`).send({ ...fix, rev: quote.rev }).expect(403);
    quote = (await p.buyer.post(`/api/staff/quotes/${quote._id}/figures`).send({ ...fix, rev: quote.rev }).expect(200)).body;
    await p.buyer.post(`/api/staff/quotes/${quote._id}/figures`).send({ ...fix, value: 11, rev: quote.rev - 1 }).expect(409); // an out-of-date screen
    quote = (await p.buyer.post(`/api/staff/quotes/${quote._id}/figures`).send({ target: 'currency', rev: quote.rev }).expect(200)).body;
    expect(quote.lines[0].cells.overhead).toMatchObject({ original: null, open: false, resolutions: [{ action: 'corrected', value: 10, by: { name: 'Bea Buyer' } }] });
    quote = (await p.buyer.post(`/api/staff/quotes/${quote._id}/confirm`).send({ rev: quote.rev }).expect(200)).body;
    expect(quote.status).toBe('confirmed');
    await p.buyer.post(`/api/staff/quotes/${quote._id}/figures`).send({ ...fix, rev: quote.rev }).expect(409);
  });
  it('keeps an upload while the document service is down and reads it when the service is back', async () => {
    const rfq = await p.sentRfq(p.supplierId.active);
    await p.upload(p.active, rfq).expect(202);
    await p.work(async () => { throw new Error('ECONNREFUSED'); });
    let [quote] = (await p.active.get(`/api/supplier/rfqs/${rfq}/quotes`)).body;
    expect(quote).toMatchObject({ status: 'queued', statusNote: 'Received on time. Reading is delayed and will continue automatically.' });
    await p.wait(22 * 24); // the deadline passes meanwhile; the quote was in time, so it is still read
    await p.ctx.store.c.jobs.updateMany({ status: 'queued' }, { $set: { runAt: new Date(0) } });
    await p.work();
    [quote] = (await p.active.get(`/api/supplier/rfqs/${rfq}/quotes`)).body;
    expect(quote.status).toBe('to_confirm');
  });
});

describe('deadlines on the simulated clock', () => {
  it('reminds once, 24 hours before, and only suppliers without a quote', async () => {
    const rfq = await p.sentRfq(p.supplierId.approved, p.supplierId.active);
    await p.upload(p.active, rfq).expect(202);
    const reminders = async (who: Portal['approved']) => (await who.get('/api/supplier/notifications')).body.filter((n: { type: string; rfqId: string }) => n.type === 'deadline_reminder' && n.rfqId === rfq).length;
    await p.wait(20 * 24 - 1);
    expect(await reminders(p.approved)).toBe(0);
    await p.wait(2);
    await p.wait(1);
    expect([await reminders(p.approved), await reminders(p.active)]).toEqual([1, 0]);
  });
  it('refuses a late quote even if the closing job has not run yet, then closes the RFQ', async () => {
    const rfq = await p.sentRfq(p.supplierId.approved);
    await p.ctx.clock.advance(21 * 24 * 3_600_000 + 1000); // the clock moves, the job does not run
    const late = await p.upload(p.approved, rfq);
    expect([late.status, late.body.code]).toEqual([409, 'deadline_passed']);
    await p.wait(0.001);
    expect((await p.approved.get(`/api/supplier/rfqs/${rfq}`)).body.status).toBe('closed');
    const closings = await p.ctx.store.c.audit.countDocuments({ action: 'rfq.closed', 'entity.id': rfq });
    expect(closings).toBe(1);
  });
  it('escalates an approval nobody has touched, once', async () => {
    const { body } = await p.draft([p.supplierId.active], { submit: true });
    await p.wait(47);
    const count = () => p.ctx.store.c.audit.countDocuments({ action: 'approval.escalated', 'entity.id': body._id });
    expect(await count()).toBe(0);
    await p.wait(2);
    await p.wait(1);
    expect(await count()).toBe(1);
    expect((await p.manager.get('/api/staff/notifications')).body[0].message).toContain(body.code);
  });
});

describe('award', () => {
  it('splits business over two suppliers and makes the winners Active in one step', async () => {
    const q = await openPortal();
    const { approved, active } = q.supplierId;
    const rfq = await q.sentRfq(approved, active);
    await q.upload(q.approved, rfq).expect(202);
    await q.upload(q.active, rfq).expect(202);
    await q.work();
    await q.upload(q.approved, rfq).expect(202); // a damaged second file must not cost this supplier its first quote
    await q.work(async () => { throw new UnreadableWorkbook('The file could not be opened.'); });
    await q.wait(21 * 24 + 1);
    const award = (splits: [string, number][]) => q.buyer.post(`/api/staff/rfqs/${rfq}/award`).send({ splits: splits.map(([supplierId, share]) => ({ supplierId, share })), reason: 'Best price' });
    expect((await award([[approved, 60], [active, 40]]).expect(422)).body.code).toBe('quote_not_confirmed');
    for (const v of (await q.buyer.get(`/api/staff/rfqs/${rfq}/quotes`)).body) if (v.status === 'to_confirm') await q.buyer.post(`/api/staff/quotes/${v._id}/confirm`).send({ rev: v.rev }).expect(200);
    await award([[approved, 60], [active, 30]]).expect(422);
    await award([[approved, 60], [approved, 40]]).expect(422);
    await award([[approved, 60], [active, 40]]).expect(200);
    expect((await q.approved.get(`/api/supplier/rfqs/${rfq}`)).body).toMatchObject({ status: 'closed', yourShare: null }); // still internal
    await q.buyer.post(`/api/staff/rfqs/${rfq}/award/approve`).expect(403);
    await q.manager.post(`/api/staff/rfqs/${rfq}/award/approve`).expect(200);
    expect((await q.approved.get('/api/supplier/company')).body.state).toBe('active');
    expect((await q.approved.get(`/api/supplier/rfqs/${rfq}`)).body.yourShare).toBe(60);
    await q.close();
  });
});

describe('audit log', () => {
  it('is readable by the manager only and proves it is complete', async () => {
    await p.buyer.get('/api/staff/audit').expect(403);
    expect((await p.manager.get('/api/staff/audit').expect(200)).body.length).toBeGreaterThan(10);
    expect((await p.manager.get('/api/staff/audit/verify')).body).toMatchObject({ intact: true });
    await p.ctx.store.c.audit.updateOne({ seq: 5 }, { $set: { 'actor.name': 'Somebody else' } });
    expect((await p.manager.get('/api/staff/audit/verify')).body).toMatchObject({ intact: false, broken: { seq: 5 } });
  });
  it('has no way to change or delete an entry over the API', async () => {
    for (const verb of ['put', 'patch', 'delete', 'post'] as const) await p.manager[verb]('/api/staff/audit').expect(404);
  });
});
