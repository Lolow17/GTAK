// Stockage GTAK : SQLite intégré à Node (aucun serveur de base de données à installer).
// Les positions des militaires ne sont PAS stockées sur disque : elles restent en mémoire.
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';

const SCHEMA = `
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  callsign TEXT NOT NULL UNIQUE COLLATE NOCASE,
  role TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS tokens (
  hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS missions (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  brief TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'active',
  created_by TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS objects (
  id TEXT PRIMARY KEY,
  mission_id TEXT NOT NULL REFERENCES missions(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  geom TEXT NOT NULL,
  props TEXT NOT NULL,
  created_by TEXT,
  created_by_callsign TEXT,
  track TEXT NOT NULL DEFAULT '[]',
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS objects_mission ON objects(mission_id);
CREATE TABLE IF NOT EXISTS chat (
  id TEXT PRIMARY KEY,
  mission_id TEXT NOT NULL REFERENCES missions(id) ON DELETE CASCADE,
  uid TEXT,
  callsign TEXT,
  text TEXT NOT NULL,
  ts INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS chat_mission ON chat(mission_id, ts);
CREATE TABLE IF NOT EXISTS files (
  id TEXT PRIMARY KEY,
  mission_id TEXT NOT NULL REFERENCES missions(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  mime TEXT NOT NULL,
  size INTEGER NOT NULL,
  created_by TEXT,
  created_at INTEGER NOT NULL
);
`;

const rowToMission = (r) =>
  r && {
    id: r.id,
    name: r.name,
    brief: JSON.parse(r.brief),
    status: r.status,
    createdBy: r.created_by,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };

const rowToObject = (r) =>
  r && {
    id: r.id,
    missionId: r.mission_id,
    kind: r.kind,
    geom: JSON.parse(r.geom),
    props: JSON.parse(r.props),
    createdBy: r.created_by,
    createdByCallsign: r.created_by_callsign,
    track: JSON.parse(r.track || '[]'),
    updatedAt: r.updated_at,
  };

const rowToUser = (r) => r && { id: r.id, callsign: r.callsign, role: r.role };

const rowToFile = (r) =>
  r && { id: r.id, missionId: r.mission_id, name: r.name, mime: r.mime, size: r.size, createdBy: r.created_by, createdAt: r.created_at };

export class Store {
  constructor(file = ':memory:', { now = () => Date.now() } = {}) {
    this.db = new DatabaseSync(file);
    this.db.exec(SCHEMA);
    this.migrate();
    this.now = now;
  }

  /** Mises à jour du schéma pour les bases créées par une version précédente. */
  migrate() {
    const cols = this.db.prepare('PRAGMA table_info(objects)').all().map((c) => c.name);
    if (!cols.includes('track')) this.db.exec("ALTER TABLE objects ADD COLUMN track TEXT NOT NULL DEFAULT '[]'");
  }

  close() {
    this.db.close();
  }

  // --- Utilisateurs et jetons ---
  upsertUser(callsign, role) {
    const existing = this.db.prepare('SELECT * FROM users WHERE callsign = ?').get(callsign);
    if (existing) {
      if (existing.role !== role) this.db.prepare('UPDATE users SET role = ? WHERE id = ?').run(role, existing.id);
      return { ...rowToUser(existing), role };
    }
    const id = randomUUID();
    this.db.prepare('INSERT INTO users (id, callsign, role, created_at) VALUES (?, ?, ?, ?)').run(id, callsign, role, this.now());
    return { id, callsign, role };
  }

  getUser(id) {
    return rowToUser(this.db.prepare('SELECT * FROM users WHERE id = ?').get(id));
  }

  addToken(hash, userId) {
    this.db.prepare('INSERT INTO tokens (hash, user_id, created_at) VALUES (?, ?, ?)').run(hash, userId, this.now());
  }

  userByTokenHash(hash, maxAgeMs) {
    const r = this.db
      .prepare('SELECT u.*, t.created_at AS token_created FROM tokens t JOIN users u ON u.id = t.user_id WHERE t.hash = ?')
      .get(hash);
    if (!r) return null;
    if (maxAgeMs && this.now() - r.token_created > maxAgeMs) {
      this.deleteToken(hash);
      return null;
    }
    return rowToUser(r);
  }

  deleteToken(hash) {
    this.db.prepare('DELETE FROM tokens WHERE hash = ?').run(hash);
  }

  // --- Missions (dossiers d'intervention) ---
  createMission({ name, brief = {}, createdBy }) {
    const id = randomUUID();
    const t = this.now();
    this.db
      .prepare('INSERT INTO missions (id, name, brief, status, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(id, name, JSON.stringify(brief), 'active', createdBy ?? null, t, t);
    return this.getMission(id);
  }

  getMission(id) {
    return rowToMission(this.db.prepare('SELECT * FROM missions WHERE id = ?').get(id));
  }

  listMissions() {
    return this.db.prepare('SELECT * FROM missions ORDER BY status = \'active\' DESC, updated_at DESC').all().map(rowToMission);
  }

  updateMission(id, { name, brief, status }) {
    const m = this.getMission(id);
    if (!m) return null;
    this.db
      .prepare('UPDATE missions SET name = ?, brief = ?, status = ?, updated_at = ? WHERE id = ?')
      .run(name ?? m.name, JSON.stringify(brief ?? m.brief), status ?? m.status, this.now(), id);
    return this.getMission(id);
  }

  // --- Objets tactiques (objectif, marqueurs, zones, postes, plans) ---
  getObject(id) {
    return rowToObject(this.db.prepare('SELECT * FROM objects WHERE id = ?').get(id));
  }

  listObjects(missionId) {
    return this.db.prepare('SELECT * FROM objects WHERE mission_id = ? ORDER BY updated_at').all(missionId).map(rowToObject);
  }

  putObject(o) {
    this.db
      .prepare(
        `INSERT INTO objects (id, mission_id, kind, geom, props, created_by, created_by_callsign, track, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET geom = excluded.geom, props = excluded.props, track = excluded.track, updated_at = excluded.updated_at`,
      )
      .run(o.id, o.missionId, o.kind, JSON.stringify(o.geom), JSON.stringify(o.props), o.createdBy, o.createdByCallsign, JSON.stringify(o.track ?? []), o.updatedAt);
    return this.getObject(o.id);
  }

  deleteObject(id) {
    this.db.prepare('DELETE FROM objects WHERE id = ?').run(id);
  }

  // --- Messagerie ---
  addChat(msg) {
    this.db
      .prepare('INSERT INTO chat (id, mission_id, uid, callsign, text, ts) VALUES (?, ?, ?, ?, ?, ?)')
      .run(msg.id, msg.missionId, msg.uid, msg.callsign, msg.text, msg.ts);
    return msg;
  }

  listChat(missionId, limit = 100) {
    return this.db
      .prepare('SELECT * FROM (SELECT * FROM chat WHERE mission_id = ? ORDER BY ts DESC LIMIT ?) ORDER BY ts')
      .all(missionId, limit)
      .map((r) => ({ id: r.id, missionId: r.mission_id, uid: r.uid, callsign: r.callsign, text: r.text, ts: r.ts }));
  }

  // --- Fichiers (photos, plans) ---
  addFile({ missionId, name, mime, size, createdBy }) {
    const id = randomUUID();
    this.db
      .prepare('INSERT INTO files (id, mission_id, name, mime, size, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(id, missionId, name, mime, size, createdBy, this.now());
    return this.getFile(id);
  }

  getFile(id) {
    return rowToFile(this.db.prepare('SELECT * FROM files WHERE id = ?').get(id));
  }

  listFiles(missionId) {
    return this.db.prepare('SELECT * FROM files WHERE mission_id = ? ORDER BY created_at').all(missionId).map(rowToFile);
  }
}
