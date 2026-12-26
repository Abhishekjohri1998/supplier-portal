/** Runs the API with a temporary MongoDB, for machines without Docker. Data is lost when it stops. */
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { config } from '../src/config.js';
import { start } from '../src/server.js';

const mongo = await MongoMemoryReplSet.create({ replSet: { count: 1 }, binary: { version: '7.0.14' } });
const app = await start({ ...config, mongoUrl: mongo.getUri() });
console.log(`API ready on port ${config.port} with a temporary database`);
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => void app.stop().then(() => mongo.stop()).then(() => process.exit(0)));
