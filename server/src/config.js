// Configuration du serveur GTAK.
// Variables d'environnement : GTAK_PORT, GTAK_HOST, GTAK_DATA, GTAK_TEAM_CODE, GTAK_CHEF_CODE.
// Sans codes fournis, le serveur en génère au premier lancement et les garde dans data/config.json.
import fs from 'node:fs';
import path from 'node:path';
import { randomInt } from 'node:crypto';
import { fileURLToPath } from 'node:url';

export const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

const genCode = () => String(randomInt(0, 1_000_000)).padStart(6, '0');

export function loadConfig(env = process.env) {
  const dataDir = path.resolve(env.GTAK_DATA || path.join(ROOT_DIR, 'data'));
  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });

  const cfgFile = path.join(dataDir, 'config.json');
  let saved = {};
  if (fs.existsSync(cfgFile)) saved = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
  const teamCode = env.GTAK_TEAM_CODE || saved.teamCode || genCode();
  let chefCode = env.GTAK_CHEF_CODE || saved.chefCode || genCode();
  while (chefCode === teamCode) chefCode = genCode();
  if (!env.GTAK_TEAM_CODE || !env.GTAK_CHEF_CODE) {
    fs.writeFileSync(cfgFile, JSON.stringify({ teamCode, chefCode }, null, 2), { mode: 0o600 });
  }

  const certDir = path.join(dataDir, 'certs');
  const keyPath = path.join(certDir, 'server.key');
  const certPath = path.join(certDir, 'server.crt');
  const tls = fs.existsSync(keyPath) && fs.existsSync(certPath) ? { key: fs.readFileSync(keyPath), cert: fs.readFileSync(certPath) } : null;

  return {
    rootDir: ROOT_DIR,
    dataDir,
    host: env.GTAK_HOST || '0.0.0.0',
    port: Number(env.GTAK_PORT || (tls ? 8443 : 8080)),
    teamCode,
    chefCode,
    tls,
    caCertPath: path.join(certDir, 'ca.crt'),
  };
}
