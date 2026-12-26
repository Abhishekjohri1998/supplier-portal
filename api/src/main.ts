import { config } from './config.js';
import { start } from './server.js';

const app = await start(config);
console.log(`API ready on port ${config.port}`);
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => void app.stop().then(() => process.exit(0)));
