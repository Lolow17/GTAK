// Point d'entrée du serveur GTAK.
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { loadConfig } from './config.js';
import { Store } from './store.js';
import { Auth } from './auth.js';
import { Hub } from './hub.js';
import { createHandler } from './http.js';

const HEARTBEAT_MS = 20_000;

export function createGtakServer(config, { log = () => {} } = {}) {
  const store = new Store(config.dbFile ?? path.join(config.dataDir, 'gtak.db'));
  const auth = new Auth(store, config);
  const hub = new Hub(store, { log });
  const handler = createHandler({ config, store, auth, hub, log });
  const server = config.tls ? https.createServer(config.tls, handler) : http.createServer(handler);
  const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });

  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url, 'http://localhost');
    const reject = (code, text) => {
      socket.write(`HTTP/1.1 ${code} ${text}\r\nConnection: close\r\n\r\n`);
      socket.destroy();
    };
    if (url.pathname !== '/ws') return reject(404, 'Not Found');
    // Un navigateur doit venir de notre propre origine (protection contre le détournement de session).
    if (req.headers.origin && new URL(req.headers.origin).host !== req.headers.host) return reject(403, 'Forbidden');
    const user = auth.userFromRequest(req);
    if (!user) return reject(401, 'Unauthorized');

    wss.handleUpgrade(req, socket, head, (ws) => {
      ws.isAlive = true;
      const conn = {
        send: (o) => ws.readyState === ws.OPEN && ws.send(JSON.stringify(o)),
        close: () => ws.close(),
      };
      hub.attach(conn, user);
      log(`connecté : ${user.callsign}`);
      ws.on('pong', () => (ws.isAlive = true));
      ws.on('message', (data, isBinary) => {
        if (!isBinary) hub.receive(conn, data.toString('utf8'));
      });
      ws.on('close', () => {
        hub.detach(conn);
        log(`déconnecté : ${user.callsign}`);
      });
      ws.on('error', () => ws.terminate());
    });
  });

  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (!ws.isAlive) {
        ws.terminate();
        continue;
      }
      ws.isAlive = false;
      ws.ping();
    }
  }, HEARTBEAT_MS);
  heartbeat.unref();

  return {
    server,
    store,
    hub,
    auth,
    listen(port = config.port, host = config.host) {
      return new Promise((resolve) => server.listen(port, host, () => resolve(server.address())));
    },
    async close() {
      clearInterval(heartbeat);
      for (const ws of wss.clients) ws.terminate();
      await new Promise((r) => server.close(r));
      store.close();
    },
  };
}

function lanAddresses() {
  return Object.values(os.networkInterfaces())
    .flat()
    .filter((i) => i && i.family === 'IPv4' && !i.internal)
    .map((i) => i.address);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const config = loadConfig();
  const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
  const gtak = createGtakServer(config, { log });
  const addr = await gtak.listen();
  const scheme = config.tls ? 'https' : 'http';
  console.log('\n=== Serveur GTAK démarré ===');
  console.log(`  Local  : ${scheme}://localhost:${addr.port}`);
  for (const ip of lanAddresses()) console.log(`  Réseau : ${scheme}://${ip}:${addr.port}`);
  console.log(`  Code équipe : ${config.teamCode}`);
  console.log(`  Code chef   : ${config.chefCode}`);
  if (!config.tls) {
    console.log('\n  ⚠ Pas de certificat : HTTP simple. Sur iPhone, la géolocalisation exige HTTPS.');
    console.log('    Lancez "npm run certs" puis redémarrez le serveur.');
  } else {
    console.log(`\n  Certificat racine à installer sur les iPhone : ${scheme}://<adresse>:${addr.port}/ca.crt`);
  }
  console.log('');
  const stop = async () => {
    await gtak.close();
    process.exit(0);
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}
