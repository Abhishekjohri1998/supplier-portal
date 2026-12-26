import cookieParser from 'cookie-parser';
import express, { type ErrorRequestHandler } from 'express';
import { MulterError } from 'multer';
import { z, ZodError } from 'zod';
import type { Ctx } from '../context.js';
import { AppError } from '../domain/errors.js';
import { checkPassword, COOKIE, requireRole, requireSession, signSession } from './auth.js';
import { staffRoutes } from './staff.js';
import { supplierRoutes } from './supplier.js';

export function createApp(ctx: Ctx) {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '200kb' }), cookieParser());

  app.get('/api/health', async (_req, res) => {
    await ctx.store.db.command({ ping: 1 });
    res.json({ ok: true });
  });
  app.post('/api/login', async (req, res) => {
    const { email, password } = z.object({ email: z.string().max(200), password: z.string().max(200) }).parse(req.body);
    const user = await ctx.store.c.users.findOne({ email: email.trim().toLowerCase() });
    if (!user || !checkPassword(password, user.passwordHash)) throw new AppError(401, 'bad_login', 'Wrong email or password.');
    // SameSite=Strict stops other sites from using the session; httpOnly keeps it away from scripts.
    res.cookie(COOKIE, signSession(ctx, user), { httpOnly: true, sameSite: 'strict', maxAge: 12 * 3_600_000, path: '/' });
    res.json({ name: user.name, role: user.role });
  });
  app.post('/api/logout', (_req, res) => {
    res.clearCookie(COOKIE, { path: '/' }).status(204).end();
  });

  app.use('/api', requireSession(ctx));
  app.get('/api/me', (req, res) => {
    res.json({ id: req.actor.id, name: req.actor.name, role: req.actor.role });
  });
  app.get('/api/clock', (_req, res) => {
    res.json({ now: ctx.clock.now(), offsetMs: ctx.clock.offset });
  });
  app.use('/api/staff', requireRole('buyer', 'manager'), staffRoutes(ctx));
  app.use('/api/supplier', requireRole('supplier'), supplierRoutes(ctx));
  app.use('/api', () => {
    throw new AppError(404, 'not_found', 'Not found');
  });

  const onError: ErrorRequestHandler = (error, _req, res, next) => {
    if (res.headersSent) return next(error);
    if (error instanceof AppError) return void res.status(error.status).json({ code: error.code, message: error.message });
    if (error instanceof ZodError) {
      return void res.status(400).json({ code: 'bad_request', message: error.issues.map((i) => `${i.path.join('.') || 'request'}: ${i.message}`).join('; ') });
    }
    if (error instanceof MulterError) {
      const tooBig = error.code === 'LIMIT_FILE_SIZE';
      return void res.status(tooBig ? 413 : 400).json({ code: error.code, message: tooBig ? 'The file is larger than 30 MB.' : error.message });
    }
    const status = typeof error?.status === 'number' && error.status < 500 ? error.status : 500; // body-parser and sendFile set one
    if (status === 500) console.error(error);
    res.status(status).json({ code: 'error', message: status === 500 ? 'Something went wrong on our side.' : 'The request could not be read.' });
  };
  app.use(onError);
  return app;
}
