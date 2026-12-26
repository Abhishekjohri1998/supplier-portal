/** What the scripts here share: signing in and calling the portal from outside, as a browser would. */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

export const base = process.argv[2] ?? 'http://localhost:8080';
const samples = new URL('../docs-service/samples/', import.meta.url);
export const step = (text) => console.log(`✓ ${text}`);
export const until = async (what, check, ms = 60_000) => {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 300))) {
    const value = await check();
    if (value) return value;
  }
  throw new Error(`Timed out waiting for: ${what}`);
};

export async function signIn(who) {
  const res = await fetch(`${base}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: `${who}@portal.test`, password: 'demo1234' }) });
  assert.equal(res.status, 200, `sign in as ${who}`);
  const cookie = res.headers.getSetCookie()[0].split(';')[0];
  const call = async (method, path, body, expected = [200, 201, 202]) => {
    const form = body instanceof FormData;
    const r = await fetch(`${base}/api${path}`, { method, headers: { cookie, ...(body && !form ? { 'Content-Type': 'application/json' } : {}) }, body: form ? body : body && JSON.stringify(body) });
    const type = r.headers.get('content-type') ?? '';
    const data = type.includes('json') ? await r.json() : new Uint8Array(await r.arrayBuffer());
    assert.ok([expected].flat().includes(r.status), `${who}: ${method} ${path} gave ${r.status}, expected ${expected}: ${JSON.stringify(data).slice(0, 300)}`);
    return data;
  };
  const upload = async (rfqId, name, expected) => {
    const form = new FormData();
    form.set('file', new Blob([await readFile(new URL(name, samples))]), name);
    return call('POST', `/supplier/rfqs/${rfqId}/quotes`, form, expected);
  };
  return { cookie, upload, get: (p, e) => call('GET', p, undefined, e), post: (p, b, e) => call('POST', p, b ?? {}, e) };
}

export const ready = () => until('the portal to start', () => fetch(`${base}/api/health`).then((r) => r.ok, () => false), 120_000);
