import { statSync } from 'node:fs';
import path from 'node:path';
import { Router } from 'express';
import { ObjectId } from 'mongodb';
import { z } from 'zod';
import { audit, change, type Ctx } from '../context.js';
import { findBreak } from '../domain/audit.js';
import { COST_FIELDS } from '../domain/costs.js';
import { notFound } from '../domain/errors.js';
import { canReceiveRfq, nextSupplierStates, SUPPLIER_STATES } from '../domain/supplierState.js';
import { addComment, listComments } from '../services/comments.js';
import { confirmQuote, decideFigure } from '../services/quotes.js';
import { createRfq, decideAward, decideRfq, getRfq, recommendAward, sendRfq, setBidList, submitRfq } from '../services/rfqs.js';
import { changeSupplierState } from '../services/suppliers.js';
import { requireRole } from './auth.js';
import { idParam, zComment, zId, zReason } from './input.js';

/** Everything for the buying company. The whole router is closed to suppliers in app.ts. */
export function staffRoutes(ctx: Ctx): Router {
  const r = Router();
  const { c } = ctx.store;
  const buyer = requireRole('buyer');
  const manager = requireRole('manager');

  r.get('/suppliers', async (_req, res) => {
    const list = await c.suppliers.find().sort({ name: 1 }).toArray();
    res.json(list.map((s) => ({ ...s, eligible: canReceiveRfq(s.state), next: nextSupplierStates(s.state) })));
  });
  r.post('/suppliers/:id/state', manager, async (req, res) => {
    const { to, reason } = zReason.extend({ to: z.enum(SUPPLIER_STATES) }).parse(req.body);
    res.json(await changeSupplierState(ctx, req.actor, idParam(req.params.id), to, reason));
  });

  r.get('/parts', async (_req, res) => res.json(await c.parts.find().toArray()));
  r.get('/parts/:id/model', async (req, res) => {
    const part = await c.parts.findOne({ _id: idParam(req.params.id) });
    if (!part) throw notFound('Part');
    sendModel(ctx, res, part.model.file);
  });

  r.get('/rfqs', async (_req, res) => {
    const rows = await c.rfqs.aggregate([
      { $sort: { _id: -1 } }, { $limit: 200 },
      { $lookup: { from: 'invitations', localField: '_id', foreignField: 'rfqId', as: 'inv' } },
      { $set: { quotesReceived: { $size: { $filter: { input: '$inv', cond: { $gt: ['$$this.quoteCount', 0] } } } } } },
      { $unset: ['inv', 'items'] },
    ]).toArray();
    res.json(rows);
  });
  r.post('/rfqs', buyer, async (req, res) => {
    const input = z.object({
      title: z.string().max(120).optional(), partId: zId, quantity: z.number().int().positive().max(10_000_000), currency: z.string().regex(/^[A-Z]{3}$/),
      responseDays: z.number().int().min(1).max(90).default(21), supplierIds: z.array(zId).max(50), submit: z.boolean().default(false),
    }).parse(req.body);
    res.status(201).json(await createRfq(ctx, req.actor, input));
  });
  r.get('/rfqs/:id', async (req, res) => res.json(await getRfq(ctx, idParam(req.params.id))));
  r.put('/rfqs/:id/bid-list', buyer, async (req, res) => {
    const { supplierIds } = z.object({ supplierIds: z.array(zId).max(50) }).parse(req.body);
    res.json(await setBidList(ctx, req.actor, idParam(req.params.id), supplierIds));
  });
  r.post('/rfqs/:id/submit', buyer, async (req, res) => res.json(await submitRfq(ctx, req.actor, idParam(req.params.id))));
  r.post('/rfqs/:id/approve', manager, async (req, res) => res.json(await decideRfq(ctx, req.actor, idParam(req.params.id), true, '')));
  r.post('/rfqs/:id/reject', manager, async (req, res) => res.json(await decideRfq(ctx, req.actor, idParam(req.params.id), false, zReason.parse(req.body ?? {}).reason)));
  r.post('/rfqs/:id/send', buyer, async (req, res) => res.json(await sendRfq(ctx, req.actor, idParam(req.params.id))));

  r.get('/rfqs/:id/quotes', async (req, res) => {
    const rfq = await getRfq(ctx, idParam(req.params.id));
    res.json(await c.quoteVersions.find({ rfqId: rfq._id }).sort({ supplierId: 1, version: -1 }).toArray());
  });
  r.post('/quotes/:id/figures', buyer, async (req, res) => {
    const cell = { target: z.literal('cell'), itemNumber: z.string(), field: z.enum(COST_FIELDS), rev: z.number().int() };
    const { rev, ...decision } = z.union([
      z.object({ ...cell, action: z.literal('corrected'), value: z.number().min(0).max(1e9) }),
      z.object({ ...cell, action: z.literal('accepted') }),
      z.object({ target: z.literal('currency'), rev: z.number().int() }),
    ]).parse(req.body);
    res.json(await decideFigure(ctx, req.actor, idParam(req.params.id), rev, decision));
  });
  r.post('/quotes/:id/confirm', buyer, async (req, res) => {
    const { rev } = z.object({ rev: z.number().int() }).parse(req.body);
    res.json(await confirmQuote(ctx, req.actor, idParam(req.params.id), rev));
  });
  r.get('/files/:id', async (req, res) => sendWorkbook(ctx, res, idParam(req.params.id), null));

  r.post('/rfqs/:id/award', buyer, async (req, res) => {
    const { splits, reason } = zReason.extend({ splits: z.array(z.object({ supplierId: zId, share: z.number() })).min(1).max(10) }).parse(req.body);
    res.json(await recommendAward(ctx, req.actor, idParam(req.params.id), splits, reason));
  });
  r.post('/rfqs/:id/award/approve', manager, async (req, res) => res.json(await decideAward(ctx, req.actor, idParam(req.params.id), true, '')));
  r.post('/rfqs/:id/award/reject', manager, async (req, res) => res.json(await decideAward(ctx, req.actor, idParam(req.params.id), false, zReason.parse(req.body ?? {}).reason)));

  // The buyer always names the supplier, so two suppliers' threads are never mixed in one answer.
  r.get('/rfqs/:id/suppliers/:supplierId/comments', async (req, res) => res.json(await listComments(ctx, idParam(req.params.id), idParam(req.params.supplierId))));
  r.post('/rfqs/:id/suppliers/:supplierId/comments', async (req, res) => {
    res.status(201).json(await addComment(ctx, req.actor, idParam(req.params.id), idParam(req.params.supplierId), zComment.parse(req.body)));
  });

  r.get('/notifications', async (req, res) => {
    res.json(await c.notifications.find({ role: req.actor.role as 'buyer' | 'manager' }).sort({ _id: -1 }).limit(20).toArray());
  });
  r.get('/audit', manager, async (req, res) => {
    const before = z.coerce.number().int().positive().optional().parse(req.query.before);
    res.json(await c.audit.find(before ? { seq: { $lt: before } } : {}, { projection: { _id: 0 } }).sort({ seq: -1 }).limit(100).toArray());
  });
  r.get('/audit/verify', manager, async (_req, res) => {
    const entries = await c.audit.find({}, { projection: { _id: 0 } }).sort({ seq: 1 }).toArray();
    const head = await c.settings.findOne({ _id: 'audit' });
    // The counter remembers how many entries there should be, so cutting off the newest ones also shows.
    const broken = findBreak(entries) ?? ((head?.seq ?? 0) !== entries.length ? { seq: entries.length + 1, reason: 'entry is missing' } : null);
    res.json({ entries: entries.length, intact: !broken, broken });
  });

  /** For testing deadlines without waiting. It only goes forward. */
  r.post('/clock/advance', async (req, res) => {
    const { hours } = z.object({ hours: z.number().positive().max(24 * 365) }).parse(req.body);
    await ctx.clock.advance(hours * 3_600_000);
    await change(ctx, [], (s) => audit(ctx, s, { actor: req.actor, action: 'clock.advanced', entity: { type: 'clock', id: new ObjectId(req.actor.id), label: 'Simulated clock' }, data: { hours } }));
    ctx.events.emit('sweep');
    ctx.events.emit('change', { topic: 'clock', supplierIds: 'all' });
    res.json({ now: ctx.clock.now(), offsetMs: ctx.clock.offset });
  });
  return r;
}

export function sendModel(ctx: Ctx, res: import('express').Response, file: string) {
  // "no-cache" lets the browser keep the file but makes it ask first, so access is checked every time.
  const full = path.join(ctx.config.assetsDir, 'models', path.basename(file));
  // The proxy compresses the file on the way out and drops its length, so the viewer gets the size here for its progress bar.
  res.sendFile(full, { headers: { 'Content-Type': 'model/gltf-binary', 'Cache-Control': 'private, no-cache', 'X-File-Size': statSync(full).size }, cacheControl: false });
}

export async function sendWorkbook(ctx: Ctx, res: import('express').Response, id: ObjectId, supplierId: ObjectId | null) {
  const [file] = await ctx.store.files.find({ _id: id, ...(supplierId ? { 'metadata.supplierId': supplierId } : {}) }).toArray();
  if (!file) throw notFound('File');
  res.attachment(file.filename).type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet').set('X-Content-Type-Options', 'nosniff');
  ctx.store.files.openDownloadStream(id).on('error', () => res.destroy()).pipe(res);
}
