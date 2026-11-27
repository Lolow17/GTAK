// API REST + fichiers statiques de l'application.
import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { isId, validateBrief, ProtocolError } from './protocol.js';
import { publicUser } from './hub.js';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
};

const UPLOAD_TYPES = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'application/pdf': '.pdf' };
const MAX_UPLOAD = 20 * 1024 * 1024;
const MAX_JSON = 64 * 1024;

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function sendJson(res, status, body, headers = {}) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
  res.end(JSON.stringify(body));
}

async function readJson(req) {
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > MAX_JSON) throw new HttpError(413, 'Requête trop volumineuse');
    chunks.push(c);
  }
  try {
    return chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
  } catch {
    throw new HttpError(400, 'JSON invalide');
  }
}

function securityHeaders(req, res) {
  const host = req.headers.host || 'localhost';
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader(
    'Content-Security-Policy',
    [
      "default-src 'self'",
      "img-src 'self' data: blob: https://data.geopf.fr https://tile.openstreetmap.org",
      `connect-src 'self' wss://${host} ws://${host}`,
      "style-src 'self' 'unsafe-inline'",
      "frame-ancestors 'none'",
    ].join('; '),
  );
}

function safeJoin(root, rel) {
  const p = path.resolve(root, '.' + path.posix.normalize('/' + rel));
  return p === root || p.startsWith(root + path.sep) ? p : null;
}

function serveFile(res, file, extraHeaders = {}) {
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('Introuvable');
    }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'Content-Length': st.size,
      'Cache-Control': 'no-cache',
      ...extraHeaders,
    });
    fs.createReadStream(file).pipe(res);
  });
}

export function createHandler({ config, store, auth, hub, log = () => {} }) {
  const clientDir = path.resolve(config.rootDir, 'client');
  const leafletDir = path.resolve(config.rootDir, 'node_modules/leaflet/dist');
  const filesDir = path.join(config.dataDir, 'files');
  fs.mkdirSync(filesDir, { recursive: true });
  const secure = Boolean(config.tls);

  function requireUser(req) {
    const user = auth.userFromRequest(req);
    if (!user) throw new HttpError(401, 'Non connecté');
    return user;
  }

  function requireChef(user) {
    if (user.role !== 'chef') throw new HttpError(403, 'Réservé aux chefs');
  }

  function requireMission(id) {
    if (!isId(id)) throw new HttpError(404, 'Mission introuvable');
    const m = store.getMission(id);
    if (!m) throw new HttpError(404, 'Mission introuvable');
    return m;
  }

  async function api(req, res, url) {
    const parts = url.pathname.split('/').filter(Boolean).slice(1); // sans "api"
    const method = req.method;
    const route = `${method} /${parts.map((p, i) => (i > 0 && (isId(p) && p.length > 20) ? ':id' : p)).join('/')}`;

    // Protection CSRF : toute requête qui modifie doit venir de notre propre origine.
    if (method !== 'GET' && req.headers.origin) {
      const origin = new URL(req.headers.origin);
      if (origin.host !== req.headers.host) throw new HttpError(403, 'Origine refusée');
    }

    switch (route) {
      case 'POST /login': {
        const ip = req.socket.remoteAddress || '?';
        if (!auth.allowAttempt(ip)) throw new HttpError(429, 'Trop de tentatives, réessayez dans une minute');
        const body = await readJson(req);
        const r = auth.login(body.callsign, body.code);
        if (r.error) throw new HttpError(401, r.error);
        log(`connexion : ${r.user.callsign} (${r.user.role})`);
        return sendJson(res, 200, { user: publicUser(r.user), token: r.token }, { 'Set-Cookie': auth.cookieHeader(r.token, secure) });
      }
      case 'POST /logout':
        auth.logout(auth.tokenFromRequest(req));
        return sendJson(res, 200, { ok: true }, { 'Set-Cookie': auth.cookieHeader(null, secure) });
      case 'GET /me':
        return sendJson(res, 200, { user: publicUser(requireUser(req)) });
      case 'GET /missions':
        requireUser(req);
        return sendJson(res, 200, { missions: store.listMissions() });
      case 'POST /missions': {
        const user = requireUser(req);
        requireChef(user);
        const body = await readJson(req);
        const name = typeof body.name === 'string' ? body.name.trim() : '';
        if (name.length < 2 || name.length > 80) throw new HttpError(400, 'Nom de mission invalide (2 à 80 caractères)');
        const mission = store.createMission({ name, brief: validateBrief(body.brief ?? {}), createdBy: user.id });
        log(`mission créée : ${name} par ${user.callsign}`);
        return sendJson(res, 201, { mission });
      }
      case 'GET /missions/:id': {
        requireUser(req);
        const m = requireMission(parts[1]);
        return sendJson(res, 200, { mission: m, files: store.listFiles(m.id) });
      }
      case 'PATCH /missions/:id': {
        const user = requireUser(req);
        requireChef(user);
        const m = requireMission(parts[1]);
        const body = await readJson(req);
        const patch = {};
        if (body.name !== undefined) {
          const name = String(body.name).trim();
          if (name.length < 2 || name.length > 80) throw new HttpError(400, 'Nom de mission invalide');
          patch.name = name;
        }
        if (body.brief !== undefined) patch.brief = validateBrief(body.brief);
        if (body.status !== undefined) {
          if (!['active', 'closed'].includes(body.status)) throw new HttpError(400, 'Statut invalide');
          patch.status = body.status;
        }
        const mission = store.updateMission(m.id, patch);
        hub.notifyMission(mission);
        return sendJson(res, 200, { mission });
      }
      case 'POST /missions/:id/files': {
        const user = requireUser(req);
        const m = requireMission(parts[1]);
        const mime = (req.headers['content-type'] || '').split(';')[0].trim();
        const ext = UPLOAD_TYPES[mime];
        if (!ext) throw new HttpError(415, 'Type de fichier non accepté (JPEG, PNG, WebP, PDF)');
        const declared = Number(req.headers['content-length'] || 0);
        if (declared > MAX_UPLOAD) throw new HttpError(413, 'Fichier trop volumineux (20 Mo max)');
        const name = (url.searchParams.get('name') || 'fichier').slice(0, 120);
        const tmp = path.join(filesDir, `.upload-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`);
        let size = 0;
        const limiter = async function* (source) {
          for await (const c of source) {
            size += c.length;
            if (size > MAX_UPLOAD) throw new HttpError(413, 'Fichier trop volumineux (20 Mo max)');
            yield c;
          }
        };
        try {
          await pipeline(req, limiter, fs.createWriteStream(tmp));
        } catch (e) {
          fs.rmSync(tmp, { force: true });
          throw e;
        }
        if (size === 0) {
          fs.rmSync(tmp, { force: true });
          throw new HttpError(400, 'Fichier vide');
        }
        const file = store.addFile({ missionId: m.id, name, mime, size, createdBy: user.id });
        fs.renameSync(tmp, path.join(filesDir, file.id));
        hub.notifyFile(file);
        return sendJson(res, 201, { file });
      }
      case 'GET /files/:id': {
        requireUser(req);
        const file = isId(parts[1]) && store.getFile(parts[1]);
        if (!file) throw new HttpError(404, 'Fichier introuvable');
        return serveFile(res, path.join(filesDir, file.id), {
          'Content-Type': file.mime,
          'Cache-Control': 'private, max-age=86400',
          'Content-Disposition': `inline; filename*=UTF-8''${encodeURIComponent(file.name)}`,
        });
      }
      default:
        throw new HttpError(404, 'Route inconnue');
    }
  }

  return async (req, res) => {
    securityHeaders(req, res);
    const url = new URL(req.url, 'http://localhost');
    try {
      if (url.pathname.startsWith('/api/')) return await api(req, res, url);
      if (url.pathname === '/ca.crt' && config.caCertPath && fs.existsSync(config.caCertPath)) {
        return serveFile(res, config.caCertPath, { 'Content-Type': 'application/x-x509-ca-cert' });
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'Méthode non autorisée');
      if (url.pathname.startsWith('/vendor/leaflet/')) {
        const f = safeJoin(leafletDir, url.pathname.slice('/vendor/leaflet/'.length));
        return f ? serveFile(res, f) : sendJson(res, 404, { error: 'Introuvable' });
      }
      const rel = url.pathname === '/' ? 'index.html' : url.pathname;
      const f = safeJoin(clientDir, rel);
      return f ? serveFile(res, f) : sendJson(res, 404, { error: 'Introuvable' });
    } catch (e) {
      if (e instanceof HttpError) return sendJson(res, e.status, { error: e.message });
      if (e instanceof ProtocolError) return sendJson(res, 400, { error: e.message });
      log('erreur HTTP', e);
      if (!res.headersSent) sendJson(res, 500, { error: 'Erreur serveur' });
    }
  };
}
