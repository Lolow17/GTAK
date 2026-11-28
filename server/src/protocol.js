// Protocole GTAK v1 : messages JSON échangés sur WebSocket.
// Chaque message a un champ `t` (type). Ce module valide et nettoie
// tout ce qui arrive des clients : rien d'autre n'entre dans le serveur.

export const PROTOCOL_VERSION = 1;

export const OBJECT_KINDS = ['objective', 'marker', 'zone', 'post', 'overlay'];
export const ZONE_ROLES = ['bouclage', 'exclusion', 'regroupement'];
export const MARKER_ICONS = ['point', 'vehicule', 'acces', 'danger', 'chien', 'camera'];
export const OBJECTIVE_TYPES = ['principal', 'personne', 'vehicule'];
export const STATUS_CODES = ['en_route', 'en_place', 'engage', 'ras', 'renfort', 'termine'];

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const MAX_POLYGON_POINTS = 200;

export class ProtocolError extends Error {
  constructor(code, message) {
    super(message || code);
    this.code = code;
  }
}

const fail = (code, message) => {
  throw new ProtocolError(code, message);
};

export const isId = (v) => typeof v === 'string' && ID_RE.test(v);
const isFiniteNum = (v) => typeof v === 'number' && Number.isFinite(v);
const isLat = (v) => isFiniteNum(v) && v >= -90 && v <= 90;
const isLon = (v) => isFiniteNum(v) && v >= -180 && v <= 180;

function lonLat(v, what) {
  if (!Array.isArray(v) || v.length !== 2 || !isLon(v[0]) || !isLat(v[1])) {
    fail('bad_geometry', `${what} doit être [lon, lat]`);
  }
  return [v[0], v[1]];
}

function optNum(v, min, max) {
  if (v === undefined || v === null) return undefined;
  if (!isFiniteNum(v) || v < min || v > max) fail('bad_value', `valeur hors limites (${min}..${max})`);
  return v;
}

function optStr(v, max, what) {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'string') fail('bad_value', `${what} doit être un texte`);
  const s = v.trim();
  if (s.length > max) fail('bad_value', `${what} trop long (max ${max})`);
  return s;
}

export function validateGeometry(g) {
  if (!g || typeof g !== 'object') fail('bad_geometry', 'géométrie manquante');
  switch (g.type) {
    case 'Point':
      return { type: 'Point', coordinates: lonLat(g.coordinates, 'Point') };
    case 'Circle': {
      const radius = g.radius;
      if (!isFiniteNum(radius) || radius < 1 || radius > 50000) fail('bad_geometry', 'rayon invalide (1..50000 m)');
      return { type: 'Circle', center: lonLat(g.center, 'centre'), radius: Math.round(radius) };
    }
    case 'Polygon': {
      const ring = Array.isArray(g.coordinates) ? g.coordinates[0] : null;
      if (!Array.isArray(ring) || ring.length < 3 || ring.length > MAX_POLYGON_POINTS) {
        fail('bad_geometry', `un polygone doit avoir 3 à ${MAX_POLYGON_POINTS} points`);
      }
      return { type: 'Polygon', coordinates: [ring.map((p) => lonLat(p, 'sommet'))] };
    }
    case 'Bounds': {
      const sw = lonLat(g.sw, 'coin sud-ouest');
      const ne = lonLat(g.ne, 'coin nord-est');
      if (sw[0] >= ne[0] || sw[1] >= ne[1]) fail('bad_geometry', 'emprise invalide');
      return { type: 'Bounds', sw, ne };
    }
    default:
      return fail('bad_geometry', 'type de géométrie inconnu');
  }
}

const GEOMETRY_BY_KIND = {
  objective: ['Point'],
  marker: ['Point'],
  post: ['Point'],
  zone: ['Circle', 'Polygon'],
  overlay: ['Bounds'],
};

function validateProps(kind, p = {}) {
  if (typeof p !== 'object' || p === null || Array.isArray(p)) fail('bad_value', 'props invalides');
  const out = {};
  const label = optStr(p.label, 80, 'label');
  const note = optStr(p.note, 500, 'note');
  if (label) out.label = label;
  if (note) out.note = note;

  if (kind === 'objective') {
    const type = p.type ?? 'principal';
    if (!OBJECTIVE_TYPES.includes(type)) fail('bad_value', "type d'objectif inconnu");
    out.type = type;
  }
  if (kind === 'zone') {
    const role = p.role ?? 'bouclage';
    if (!ZONE_ROLES.includes(role)) fail('bad_value', 'rôle de zone inconnu');
    out.role = role;
  }
  if (kind === 'marker') {
    const icon = p.icon ?? 'point';
    if (!MARKER_ICONS.includes(icon)) fail('bad_value', 'icône inconnue');
    out.icon = icon;
  }
  if (kind === 'post') {
    if (p.assignee !== undefined && p.assignee !== null && !isId(p.assignee)) fail('bad_value', 'affectation invalide');
    out.assignee = p.assignee ?? null;
  }
  if (kind === 'overlay') {
    if (!isId(p.fileId)) fail('bad_value', 'fichier du plan manquant');
    out.fileId = p.fileId;
    out.opacity = optNum(p.opacity, 0.1, 1) ?? 0.8;
  }
  return out;
}

export function validateObject(o) {
  if (!o || typeof o !== 'object') fail('bad_object', 'objet manquant');
  if (!OBJECT_KINDS.includes(o.kind)) fail('bad_object', "type d'objet inconnu");
  if (o.id !== undefined && !isId(o.id)) fail('bad_object', 'identifiant invalide');
  const geom = validateGeometry(o.geom);
  if (!GEOMETRY_BY_KIND[o.kind].includes(geom.type)) fail('bad_geometry', `géométrie ${geom.type} interdite pour ${o.kind}`);
  return { id: o.id, kind: o.kind, geom, props: validateProps(o.kind, o.props) };
}

/** Analyse un message brut venant d'un client. Lève ProtocolError si invalide. */
export function parseClientMessage(raw) {
  let m;
  try {
    m = JSON.parse(raw);
  } catch {
    fail('bad_json', 'JSON invalide');
  }
  if (!m || typeof m !== 'object' || Array.isArray(m) || typeof m.t !== 'string') fail('bad_message', 'message invalide');

  switch (m.t) {
    case 'join':
      if (!isId(m.missionId)) fail('bad_message', 'mission invalide');
      return { t: 'join', missionId: m.missionId };
    case 'leave':
      return { t: 'leave' };
    case 'ping':
      return { t: 'ping' };
    case 'pos':
      if (!isLat(m.lat) || !isLon(m.lon)) fail('bad_message', 'position invalide');
      return {
        t: 'pos',
        lat: m.lat,
        lon: m.lon,
        acc: optNum(m.acc, 0, 100000),
        hdg: optNum(m.hdg, 0, 360),
        spd: optNum(m.spd, 0, 500),
      };
    case 'obj.put':
      return { t: 'obj.put', obj: validateObject(m.obj) };
    case 'obj.del':
      if (!isId(m.id)) fail('bad_message', 'identifiant invalide');
      return { t: 'obj.del', id: m.id };
    case 'ack':
      if (!isId(m.id)) fail('bad_message', 'identifiant invalide');
      return { t: 'ack', id: m.id };
    case 'chat': {
      const text = optStr(m.text, 500, 'message');
      if (!text) fail('bad_message', 'message vide');
      return { t: 'chat', text };
    }
    case 'status':
      if (!STATUS_CODES.includes(m.code)) fail('bad_message', 'statut inconnu');
      return { t: 'status', code: m.code };
    case 'alert':
      if (typeof m.on !== 'boolean') fail('bad_message', 'alerte invalide');
      return { t: 'alert', on: m.on };
    default:
      return fail('unknown_type', `type de message inconnu : ${m.t}`);
  }
}

// Champs du dossier d'intervention (préparation de mission).
export const BRIEF_FIELDS = ['adresse', 'dateHeure', 'objectif', 'lieux', 'dangers', 'equipes', 'consignes', 'transmissions'];

export function validateBrief(b) {
  if (!b || typeof b !== 'object' || Array.isArray(b)) fail('bad_value', 'dossier invalide');
  const out = {};
  for (const k of BRIEF_FIELDS) {
    const v = optStr(b[k], 2000, k);
    if (v) out[k] = v;
  }
  return out;
}
