import 'dotenv/config';
import { createApp } from './app.js';

const port = Number(process.env.PORT || 4101);
if (!Number.isInteger(port) || port < 1 || port > 65_535) {
  throw new Error('PORT must be an integer from 1 to 65535.');
}

const server = createApp().listen(port, () => {
  console.info(`SolPulse Lab listening on port ${port}`);
});
server.requestTimeout = 60_000;
server.headersTimeout = 15_000;

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    server.close((error) => {
      if (error) process.exitCode = 1;
    });
  });
}
