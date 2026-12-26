import { MongoMemoryReplSet } from 'mongodb-memory-server';
import type { TestProject } from 'vitest/node';

/** One real MongoDB for all test files. Each file uses its own database. MONGO_URL can point to another server. */
export default async function setup(project: TestProject) {
  if (process.env.MONGO_URL) return void project.provide('mongoUrl', process.env.MONGO_URL);
  const mongo = await MongoMemoryReplSet.create({ replSet: { count: 1 }, binary: { version: '7.0.14' } });
  project.provide('mongoUrl', mongo.getUri());
  return () => mongo.stop();
}
declare module 'vitest' {
  export interface ProvidedContext { mongoUrl: string }
}
