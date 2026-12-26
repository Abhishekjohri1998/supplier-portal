import { EventEmitter } from 'node:events';
import { createServer } from 'node:http';
import type { Config } from './config.js';
import { Clock, type Ctx } from './context.js';
import { openStore } from './db.js';
import { createApp } from './http/app.js';
import { attachLive } from './http/live.js';
import { seed } from './seed.js';
import { type ReadWorkbook, readWithService, runNextJob } from './services/extraction.js';
import { sweep } from './services/sweep.js';

export async function createContext(config: Config): Promise<Ctx> {
  const store = await openStore(config.mongoUrl, config.dbName);
  const clock = new Clock(store);
  await clock.load();
  return { store, clock, config, events: new EventEmitter() };
}

/** Repeats a task without ever overlapping itself, and keeps going after an error. */
function every(ms: number, name: string, task: () => Promise<unknown>) {
  let stopped = false;
  let again = false;
  let busy: Promise<void> | null = null;
  let timer: NodeJS.Timeout | undefined;
  const work = async () => {
    do {
      again = false;
      try {
        await task();
      } catch (error) {
        if (!stopped) console.error(`${name} failed`, error);
      }
    } while (again && !stopped);
    busy = null;
    if (!stopped) timer = setTimeout(run, ms);
  };
  const run = () => {
    if (stopped) return;
    clearTimeout(timer);
    if (busy) again = true; // asked for while running: go round once more
    else busy = work();
  };
  run();
  return {
    now: run,
    async stop() {
      stopped = true;
      clearTimeout(timer);
      await busy;
    },
  };
}

export async function start(config: Config, read: ReadWorkbook = readWithService(config.docsUrl)) {
  const ctx = await createContext(config);
  await seed(ctx);
  const server = createServer(createApp(ctx));
  attachLive(ctx, server);
  await new Promise<void>((ok) => server.listen(config.port, ok));
  const deadlines = every(config.sweepMs, 'deadline sweep', () => sweep(ctx));
  const jobs = every(config.jobPollMs, 'job worker', async () => { while (await runNextJob(ctx, read)); });
  ctx.events.on('sweep', deadlines.now);
  return {
    ctx, server,
    async stop() {
      server.closeAllConnections();
      server.close();
      await Promise.all([deadlines.stop(), jobs.stop()]);
      await ctx.store.client.close();
    },
  };
}
