/** Stops the document service, uploads quotes, starts it again. Needs the Docker setup: node scripts/docs-outage.mjs [http://localhost:8080] */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { ready, signIn, step, until } from './portal.mjs';

const compose = (...args) => execFileSync('docker', ['compose', ...args], { stdio: 'inherit' });

await ready();
const [buyer, manager, nordform, sahyadri] = await Promise.all(['buyer', 'manager', 'approved', 'active'].map(signIn));
const supplierIds = (await buyer.get('/staff/suppliers')).filter((s) => s.eligible).map((s) => s._id);
const [part] = await buyer.get('/staff/parts');
const { _id: rfq } = await buyer.post('/staff/rfqs', { partId: part._id, quantity: 500, currency: 'EUR', submit: true, supplierIds });
await manager.post(`/staff/rfqs/${rfq}/approve`);
await buyer.post(`/staff/rfqs/${rfq}/send`);

compose('stop', 'docs');
await Promise.all([nordform, sahyadri].flatMap((s) => Array.from({ length: 5 }, () => s.upload(rfq, 'sample-1-clean.xlsx'))));
const quotes = async () => (await Promise.all([nordform, sahyadri].map((s) => s.get(`/supplier/rfqs/${rfq}/quotes`)))).flat();
await until('suppliers to be told about the delay', async () => (await quotes()).some((q) => q.statusNote?.startsWith('Received on time')));
assert.equal((await quotes()).length, 10);
assert.ok((await quotes()).every((q) => q.status === 'queued' || q.status === 'reading'));
step('ten uploads are accepted and kept while the document service is down');

compose('start', 'docs');
await until('every upload to be read', async () => (await quotes()).every((q) => q.status === 'to_confirm'), 150_000);
step('all ten are read once it is back, with nothing for the suppliers to do');
