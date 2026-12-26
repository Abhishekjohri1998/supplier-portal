import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import { ObjectId } from 'mongodb';
import type { Actor, Ctx } from '../context.js';
import type { Role, User } from '../db.js';
import { AppError, forbidden } from '../domain/errors.js';

export const COOKIE = 'portal_session';

export function hashPassword(password: string): string {
  const salt = randomBytes(16);
  return `${salt.toString('hex')}:${scryptSync(password, salt, 32).toString('hex')}`;
}
export function checkPassword(password: string, stored: string): boolean {
  const [salt, hash] = stored.split(':') as [string, string];
  return timingSafeEqual(scryptSync(password, Buffer.from(salt, 'hex'), 32), Buffer.from(hash, 'hex'));
}

export const signSession = (ctx: Ctx, user: User) => jwt.sign({ sub: user._id.toHexString() }, ctx.config.jwtSecret, { algorithm: 'HS256', expiresIn: '12h' });

/** Reads the user from the database on every request, so role and company never come from the client. */
export async function actorFromToken(ctx: Ctx, token: string | undefined): Promise<Actor | null> {
  if (!token) return null;
  try {
    const { sub } = jwt.verify(token, ctx.config.jwtSecret, { algorithms: ['HS256'] }) as { sub: string };
    const user = await ctx.store.c.users.findOne({ _id: new ObjectId(sub) });
    return user && { id: sub, name: user.name, role: user.role, supplierId: user.supplierId };
  } catch {
    return null;
  }
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request { actor: Actor }
  }
}

export const requireSession = (ctx: Ctx) => async (req: Request, _res: Response, next: NextFunction) => {
  const actor = await actorFromToken(ctx, req.cookies?.[COOKIE]);
  if (!actor) throw new AppError(401, 'signed_out', 'Please sign in.');
  req.actor = actor;
  next();
};

export const requireRole = (...roles: Role[]) => (req: Request, _res: Response, next: NextFunction) => {
  if (!roles.includes(req.actor.role as Role)) throw forbidden();
  next();
};
