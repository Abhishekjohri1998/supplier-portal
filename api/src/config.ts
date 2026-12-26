import { fileURLToPath } from 'node:url';

const env = process.env;
export const config = {
  port: Number(env.PORT ?? 4000),
  mongoUrl: env.MONGO_URL ?? 'mongodb://127.0.0.1:27017/?replicaSet=rs0',
  dbName: env.MONGO_DB ?? 'supplier_portal',
  docsUrl: env.DOCS_URL ?? 'http://127.0.0.1:8000',
  jwtSecret: env.JWT_SECRET ?? 'local-demo-secret-change-me',
  assetsDir: env.ASSETS_DIR ?? fileURLToPath(new URL('../../assets/', import.meta.url)),
  samplesDir: env.SAMPLES_DIR ?? fileURLToPath(new URL('../../docs-service/samples/', import.meta.url)),
  maxUploadBytes: 30 * 1024 * 1024,
  sweepMs: Number(env.SWEEP_MS ?? 2000),
  jobPollMs: Number(env.JOB_POLL_MS ?? 500),
  approvalHours: Number(env.APPROVAL_HOURS ?? 48),
};
export type Config = typeof config;
