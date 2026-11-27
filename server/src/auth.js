// Authentification GTAK (version 1) : indicatif + code d'équipe.
// Deux codes : un code « membre » et un code « chef ». Le serveur délivre un jeton
// aléatoire ; seule son empreinte SHA-256 est stockée en base.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

const TOKEN_MAX_AGE_MS = 30 * 24 * 3600 * 1000;
const CALLSIGN_RE = /^[\p{L}\p{N} ._-]{2,24}$/u;
export const COOKIE = 'gtak_token';

const sha256 = (s) => createHash('sha256').update(s).digest('hex');

function safeEqual(a, b) {
  const ba = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}

export function parseCookies(header = '') {
  const out = {};
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

export class Auth {
  constructor(store, { teamCode, chefCode, now = () => Date.now() }) {
    this.store = store;
    this.teamCode = teamCode;
    this.chefCode = chefCode;
    this.now = now;
    this.attempts = new Map(); // ip -> { count, since }
  }

  /** Limite les essais de code : 10 par minute et par adresse IP. */
  allowAttempt(ip) {
    const t = this.now();
    const a = this.attempts.get(ip);
    if (!a || t - a.since > 60_000) {
      this.attempts.set(ip, { count: 1, since: t });
      return true;
    }
    a.count += 1;
    return a.count <= 10;
  }

  login(callsign, code) {
    const cs = typeof callsign === 'string' ? callsign.trim().toUpperCase() : '';
    if (!CALLSIGN_RE.test(cs)) return { error: 'Indicatif invalide (2 à 24 caractères)' };
    let role = null;
    if (safeEqual(code, this.chefCode)) role = 'chef';
    else if (safeEqual(code, this.teamCode)) role = 'membre';
    if (!role) return { error: 'Code incorrect' };
    const user = this.store.upsertUser(cs, role);
    const token = randomBytes(32).toString('base64url');
    this.store.addToken(sha256(token), user.id);
    return { user, token };
  }

  logout(token) {
    if (token) this.store.deleteToken(sha256(token));
  }

  tokenFromRequest(req) {
    const h = req.headers.authorization;
    if (h && h.startsWith('Bearer ')) return h.slice(7);
    return parseCookies(req.headers.cookie)[COOKIE] || null;
  }

  userFromRequest(req) {
    const token = this.tokenFromRequest(req);
    if (!token) return null;
    return this.store.userByTokenHash(sha256(token), TOKEN_MAX_AGE_MS);
  }

  cookieHeader(token, secure) {
    const maxAge = token ? Math.floor(TOKEN_MAX_AGE_MS / 1000) : 0;
    return `${COOKIE}=${token ?? ''}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;
  }
}
