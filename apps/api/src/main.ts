import { readFileSync } from 'node:fs';
import { loadConfig } from './config/config.js';
import { createApp } from './app.js';

const config = loadConfig(process.env);
const app = await createApp({
  origin: config.origin,
  httpsOptions: {
    key: readFileSync('.local/tls/key.pem'),
    cert: readFileSync('.local/tls/cert.pem'),
  },
});
await app.listen(config.port, '127.0.0.1');
console.log(
  `invoicing synthetic preview: ${config.origin}. Fixtures reset on restart.`,
);
