import http from 'node:http';
import { createApp } from './src/app.js';

const app = createApp();
const server = http.createServer((req, res) => {
  app.handleRequest(req, res);
});

server.on('error', (err) => {
  if (err && err.code === 'EADDRINUSE') {
    console.error(
      `\n[StoreGuard AI] Port ${app.config.port} is already in use.\n` +
      `Close any other open StoreGuard cmd/terminal window first, then run start.bat again.\n`
    );
    process.exit(1);
  }
  throw err;
});

server.listen(app.config.port, app.config.host, () => {
  console.log(`StoreGuard AI server running at http://${app.config.host}:${app.config.port}`);
});

function shutdown() {
  server.closeAllConnections?.();
  server.close(() => {
    app.close();
    process.exit(0);
  });
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
