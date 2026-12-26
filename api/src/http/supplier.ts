import path from 'node:path';
import { Router } from 'express';
import multer from 'multer';
import type { ObjectId } from 'mongodb';
import type { Ctx } from '../context.js';
import type { Rfq } from '../db.js';
import { AppError, forbidden, notFound } from '../domain/errors.js';
import { canReceiveRfq } from '../domain/supplierState.js';
import { addComment, listComments } from '../services/comments.js';
import { requireInvitation, submitQuote, supplierView } from '../services/quotes.js';
import { idParam, zComment } from './input.js';
import { sendModel, sendWorkbook } from './staff.js';

/** What a supplier may know about an RFQ. Other bidders, approvals and the award split stay out. */
const invitationView = (rfq: Rfq, supplierId: ObjectId, quoteCount: number) => ({
  _id: rfq._id, code: rfq.code, title: rfq.title, partNumber: rfq.partNumber, quantity: rfq.quantity, currency: rfq.currency, items: rfq.items,
  // An award in progress is internal, so the supplier only sees that the RFQ is closed.
  status: rfq.status === 'award_pending' ? 'closed' : rfq.status, sentAt: rfq.sentAt, deadline: rfq.deadline, quoteCount,
  yourShare: rfq.status === 'awarded' ? (rfq.award?.splits.find((x) => x.supplierId.equals(supplierId))?.share ?? 0) : null,
});

/**
 * Everything for suppliers. No route here reads a supplier id from the URL or the body:
 * `mine` is the company of the signed-in user, and every query below includes it.
 */
export function supplierRoutes(ctx: Ctx): Router {
  const r = Router();
  const { c } = ctx.store;
  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: ctx.config.maxUploadBytes, files: 1, fields: 0 } });

  r.get('/company', async (req, res) => {
    const company = await c.suppliers.findOne({ _id: req.actor.supplierId! });
    if (!company) throw notFound('Company');
    res.json({ name: company.name, state: company.state, canQuote: canReceiveRfq(company.state) });
  });
  r.get('/rfqs', async (req, res) => {
    const mine = req.actor.supplierId!;
    const invitations = await c.invitations.find({ supplierId: mine }).toArray();
    const rfqs = await c.rfqs.find({ _id: { $in: invitations.map((i) => i.rfqId) } }).sort({ _id: -1 }).toArray();
    res.json(rfqs.map((x) => invitationView(x, mine, invitations.find((i) => i.rfqId.equals(x._id))!.quoteCount)));
  });
  r.get('/rfqs/:id', async (req, res) => {
    const mine = req.actor.supplierId!;
    const { rfqId, quoteCount } = await requireInvitation(ctx, mine, idParam(req.params.id));
    res.json(invitationView((await c.rfqs.findOne({ _id: rfqId }))!, mine, quoteCount));
  });
  r.get('/rfqs/:id/model', async (req, res) => {
    const { rfqId } = await requireInvitation(ctx, req.actor.supplierId!, idParam(req.params.id));
    const rfq = await c.rfqs.findOne({ _id: rfqId });
    const part = await c.parts.findOne({ _id: rfq!.partId });
    if (!part) throw notFound('Part');
    sendModel(ctx, res, part.model.file);
  });
  r.get('/rfqs/:id/template', async (req, res) => {
    await requireInvitation(ctx, req.actor.supplierId!, idParam(req.params.id));
    res.download(path.join(ctx.config.samplesDir, 'cost-breakdown-template.xlsx'));
  });
  r.get('/rfqs/:id/quotes', async (req, res) => {
    const mine = req.actor.supplierId!;
    const { rfqId } = await requireInvitation(ctx, mine, idParam(req.params.id));
    res.json((await c.quoteVersions.find({ rfqId, supplierId: mine }).sort({ version: -1 }).toArray()).map(supplierView));
  });
  r.post('/rfqs/:id/quotes', async (req, res, next) => {
    // Checked before the body is read, so an uninvited caller cannot make the server hold 30 MB.
    await requireInvitation(ctx, req.actor.supplierId!, idParam(req.params.id));
    upload.single('file')(req, res, next);
  }, async (req, res) => {
    if (!req.file) throw new AppError(400, 'no_file', 'Choose a workbook to upload.');
    const name = Buffer.from(req.file.originalname, 'latin1').toString('utf8'); // multer hands file names over as latin1
    res.status(202).json(supplierView(await submitQuote(ctx, req.actor, idParam(req.params.id), { name: path.basename(name), data: req.file.buffer })));
  });
  r.get('/files/:id', async (req, res) => sendWorkbook(ctx, res, idParam(req.params.id), req.actor.supplierId!));

  r.get('/rfqs/:id/comments', async (req, res) => res.json(await listComments(ctx, idParam(req.params.id), req.actor.supplierId!)));
  r.post('/rfqs/:id/comments', async (req, res) => {
    const mine = req.actor.supplierId!;
    const company = await c.suppliers.findOne({ _id: mine });
    if (!company || !canReceiveRfq(company.state)) throw forbidden('Your company cannot comment at the moment. Please contact the buyer.');
    res.status(201).json(await addComment(ctx, req.actor, idParam(req.params.id), mine, zComment.parse(req.body)));
  });
  r.get('/notifications', async (req, res) => {
    res.json(await c.notifications.find({ supplierId: req.actor.supplierId! }).sort({ _id: -1 }).limit(20).toArray());
  });
  return r;
}
