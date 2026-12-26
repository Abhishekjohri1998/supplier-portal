import { ObjectId } from 'mongodb';
import { z } from 'zod';
import { notFound } from '../domain/errors.js';

/** A malformed id is treated like an unknown one. */
export const idParam = (value: unknown): ObjectId => {
  if (typeof value !== 'string' || !/^[a-f\d]{24}$/i.test(value)) throw notFound();
  return new ObjectId(value);
};
export const zId = z.string().regex(/^[a-f\d]{24}$/i, 'is not a valid id').transform((v) => new ObjectId(v));
export const zReason = z.object({ reason: z.string().trim().max(500).default('') });

const vec3 = z.tuple([z.number(), z.number(), z.number()]);
export const zComment = z.object({
  body: z.string().trim().min(1, 'Write a comment first').max(2000),
  anchor: z.object({ node: z.string().min(1).max(200), position: vec3, normal: vec3 }).nullable().default(null),
  parentId: zId.nullable().default(null),
});
