/**
 * Drives the running portal from outside, as a browser would: request → approval → send → upload → correct → deadline → split award.
 * It also tries what must not work. Use it on a fresh start: node scripts/end-to-end.mjs [http://localhost:8080]
 */
import assert from 'node:assert/strict';
import { base, ready, signIn, step, until } from './portal.mjs';

await ready();
const [buyer, manager, nordform, sahyadri, candidate, blocked] = await Promise.all(['buyer', 'manager', 'approved', 'active', 'candidate', 'blocked'].map(signIn));
step('everyone can sign in');

const suppliers = await buyer.get('/staff/suppliers');
const idOf = (state) => suppliers.find((s) => s.state === state)._id;
const [part] = await buyer.get('/staff/parts');
const request = { partId: part._id, quantity: 10_000, currency: 'EUR', submit: true };
await buyer.post('/staff/rfqs', { ...request, supplierIds: [idOf('blocked')] }, [400, 409, 422]);
await buyer.post('/staff/rfqs', { ...request, supplierIds: [idOf('candidate')] }, [400, 409, 422]);
step('a blocked supplier and a candidate cannot be put on a bid list');

const both = [idOf('approved'), idOf('active')];
const { _id: rfq } = await buyer.post('/staff/rfqs', { ...request, supplierIds: both });
await buyer.post(`/staff/rfqs/${rfq}/send`, {}, 409);
await buyer.post(`/staff/rfqs/${rfq}/approve`, {}, 403);
await nordform.get(`/supplier/rfqs/${rfq}`, 404);
await manager.post(`/staff/rfqs/${rfq}/approve`);
await buyer.post(`/staff/rfqs/${rfq}/send`);
step('an RFQ goes out only after the manager approved it, and suppliers do not see it earlier');

const live = [];
const socket = new WebSocket(`${base.replace(/^http/, 'ws')}/api/live`, { headers: { cookie: nordform.cookie } });
socket.onmessage = (e) => live.push(JSON.parse(e.data));
await until('the live connection', () => socket.readyState === WebSocket.OPEN, 5000);

await sahyadri.upload(rfq, 'sample-1-clean.xlsx');
const [first] = await until('the clean workbook', async () => { const q = await sahyadri.get(`/supplier/rfqs/${rfq}/quotes`); return q[0].status === 'to_confirm' && q; });
assert.equal(live.length, 0, 'Nordform was told about another supplier’s upload');
await nordform.upload(rfq, 'sample-3-missing-inconsistent.xlsx');
await until('the broken workbook', async () => (await nordform.get(`/supplier/rfqs/${rfq}/quotes`))[0].status === 'to_confirm');
await until('a live signal', () => live.some((m) => m.topic === 'quotes'), 5000);
socket.close();
step('uploads are read, and each supplier gets live signals about its own quote only');

for (const other of [nordform, candidate, blocked]) await other.get(`/supplier/files/${first.file.id}`, 404);
await candidate.get(`/supplier/rfqs/${rfq}/quotes`, 404);
await nordform.get(`/staff/rfqs/${rfq}/quotes`, 403);
assert.ok(!JSON.stringify(await nordform.get(`/supplier/rfqs/${rfq}`)).includes(idOf('active')), 'an invitation names a competitor');
step('no supplier can reach another supplier’s quote or workbook');

const quoteOf = async (id) => (await buyer.get(`/staff/rfqs/${rfq}/quotes`)).find((q) => q.supplierId === id);
let quote = await quoteOf(both[0]);
await buyer.post(`/staff/quotes/${quote._id}/confirm`, { rev: quote.rev }, 422);
const fix = async (itemNumber, field, value) => { quote = await buyer.post(`/staff/quotes/${quote._id}/figures`, { target: 'cell', itemNumber, field, action: 'corrected', value, rev: quote.rev }); };
await buyer.post(`/staff/quotes/${quote._id}/figures`, { target: 'currency', rev: quote.rev });
quote = await quoteOf(both[0]);
for (const line of quote.lines) for (const [field, cell] of Object.entries(line.cells)) {
  if (cell.open) await fix(line.itemNumber, field, cell.flags.find((f) => typeof f.suggestion === 'number')?.suggestion ?? 31.5);
}
quote = await quoteOf(both[0]);
while (quote.openCount) { // a corrected process cost can make the total disagree, which is then flagged in turn
  const line = quote.lines.find((l) => Object.values(l.cells).some((c) => c.open));
  const [field, cell] = Object.entries(line.cells).find(([, c]) => c.open);
  await fix(line.itemNumber, field, cell.flags.find((f) => typeof f.suggestion === 'number').suggestion);
  quote = await quoteOf(both[0]);
}
const changed = quote.lines.flatMap((l) => Object.values(l.cells)).filter((c) => c.resolutions.length);
assert.ok(changed.length >= 3 && changed.some((c) => c.original !== c.resolutions.at(-1).value), 'original values are kept beside corrections');
await buyer.post(`/staff/quotes/${quote._id}/confirm`, { rev: quote.rev });
const other = await quoteOf(both[1]);
await buyer.post(`/staff/quotes/${other._id}/confirm`, { rev: other.rev });
step(`flagged figures block confirmation until each is settled (${changed.length} corrected, originals kept)`);

const model = await nordform.get(`/supplier/rfqs/${rfq}/model`);
assert.equal(new TextDecoder().decode(model.slice(0, 4)), 'glTF');
await candidate.get(`/supplier/rfqs/${rfq}/model`, 404);
await nordform.post(`/supplier/rfqs/${rfq}/comments`, { body: 'Can this flange be 2 mm wider?', parentId: null, anchor: { node: 'BodyHood', position: [0, 0.1, 0.2], normal: [0, 1, 0] } });
assert.equal((await buyer.get(`/staff/rfqs/${rfq}/suppliers/${both[0]}/comments`)).length, 1);
assert.equal((await sahyadri.get(`/supplier/rfqs/${rfq}/comments`)).length, 0);
step('comments on the 3D part stay between the buyer and that supplier');

await buyer.post('/staff/clock/advance', { hours: 20 * 24 + 1 });
await until('the 24-hour reminder', async () => (await buyer.get(`/staff/rfqs/${rfq}`)).reminderSentAt);
await buyer.post('/staff/clock/advance', { hours: 24 });
await nordform.upload(rfq, 'sample-1-clean.xlsx', 409);
await until('the RFQ to close', async () => (await buyer.get(`/staff/rfqs/${rfq}`)).status === 'closed');
step('a reminder goes out 24 hours before the deadline, and late uploads are refused');

await buyer.post(`/staff/rfqs/${rfq}/award`, { reason: 'Two sources', splits: [{ supplierId: both[0], share: 60 }, { supplierId: both[1], share: 40 }] });
await buyer.post(`/staff/rfqs/${rfq}/award/approve`, {}, 403);
await manager.post(`/staff/rfqs/${rfq}/award/approve`);
assert.equal((await nordform.get(`/supplier/rfqs/${rfq}`)).yourShare, 60);
assert.equal((await buyer.get('/staff/suppliers')).find((s) => s._id === both[0]).state, 'active');
step('the award is split 60/40 and approved by the manager, and the new winner becomes Active');

await buyer.get('/staff/audit', 403);
const check = await manager.get('/staff/audit/verify');
assert.equal(check.intact, true);
step(`the audit log holds ${check.entries} entries and its chain is intact`);
