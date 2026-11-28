// Le « hub » temps réel : reçoit les messages des clients connectés,
// applique les règles et redistribue aux membres de la même mission.
import { randomUUID } from 'node:crypto';
import { parseClientMessage, ProtocolError, PROTOCOL_VERSION } from './protocol.js';
import { distance } from '../../client/js/geo.js'; // module partagé client/serveur (calcul pur)

const BUCKET_CAPACITY = 40; // rafale maximale de messages
const BUCKET_REFILL_PER_S = 10; // débit soutenu autorisé

const TRACK_MAX = 30; // positions passées conservées pour un objectif mobile
const TRACK_MIN_MOVE_M = 1; // en dessous, ce n'est pas un déplacement
const TRAIL_MS = 10 * 60_000; // traces des membres : 10 dernières minutes (en mémoire seulement)
const TRAIL_MAX = 600;

export const publicUser = (u) => ({ id: u.id, callsign: u.callsign, role: u.role });

export class Hub {
  constructor(store, { now = () => Date.now(), log = () => {} } = {}) {
    this.store = store;
    this.now = now;
    this.log = log;
    this.conns = new Map(); // conn -> { user, missionId, tokens, last }
    this.positions = new Map(); // userId -> { missionId, lat, lon, acc, hdg, spd, ts }
    this.statuses = new Map(); // userId -> { code, ts }
    this.alerts = new Map(); // missionId -> { uid, callsign, ts }
    this.users = new Map(); // userId -> user (dernier connu)
    this.trails = new Map(); // userId -> { missionId, pts: [[lat, lon, ts]] }
    this.acks = new Map(); // objectId -> Map(userId -> { uid, callsign, ts })
  }

  attach(conn, user) {
    this.conns.set(conn, { user, missionId: null, tokens: BUCKET_CAPACITY, last: this.now() });
    this.users.set(user.id, user);
    conn.send({ t: 'welcome', proto: PROTOCOL_VERSION, me: publicUser(user), serverTime: this.now() });
  }

  detach(conn) {
    const st = this.conns.get(conn);
    if (!st) return;
    this.conns.delete(conn);
    if (st.missionId) this.broadcastMember(st.missionId, st.user.id);
  }

  receive(conn, raw) {
    const st = this.conns.get(conn);
    if (!st) return;
    if (!this.takeToken(st)) {
      conn.send({ t: 'error', code: 'rate_limited', message: 'Trop de messages' });
      return;
    }
    let msg;
    try {
      msg = parseClientMessage(raw);
      this.dispatch(conn, st, msg);
    } catch (e) {
      if (e instanceof ProtocolError) conn.send({ t: 'error', code: e.code, message: e.message, ref: msg?.t });
      else {
        this.log('erreur interne', e);
        conn.send({ t: 'error', code: 'internal', message: 'Erreur serveur' });
      }
    }
  }

  takeToken(st) {
    const t = this.now();
    st.tokens = Math.min(BUCKET_CAPACITY, st.tokens + ((t - st.last) / 1000) * BUCKET_REFILL_PER_S);
    st.last = t;
    if (st.tokens < 1) return false;
    st.tokens -= 1;
    return true;
  }

  dispatch(conn, st, msg) {
    const { user } = st;
    if (msg.t === 'ping') return conn.send({ t: 'pong', serverTime: this.now() });
    if (msg.t === 'join') return this.join(conn, st, msg.missionId);
    if (msg.t === 'leave') return this.leave(st);

    const missionId = st.missionId;
    if (!missionId) throw new ProtocolError('no_mission', "Rejoignez d'abord une mission");

    switch (msg.t) {
      case 'pos': {
        const pos = { missionId, lat: msg.lat, lon: msg.lon, acc: msg.acc, hdg: msg.hdg, spd: msg.spd, ts: this.now() };
        this.positions.set(user.id, pos);
        this.addTrailPoint(user.id, pos);
        this.broadcast(missionId, { t: 'pos', uid: user.id, ...pos }, conn);
        return;
      }
      case 'obj.put': {
        const existing = msg.obj.id ? this.store.getObject(msg.obj.id) : null;
        if (existing && existing.missionId !== missionId) throw new ProtocolError('forbidden', 'Objet d\'une autre mission');
        if (existing && existing.kind !== msg.obj.kind) throw new ProtocolError('bad_object', "Le type d'un objet ne peut pas changer");
        let track = existing?.track ?? [];
        const moved = existing?.kind === 'objective' && this.pointMoved(existing.geom, msg.obj.geom);
        if (moved) {
          track = [...track, { c: existing.geom.coordinates, ts: existing.updatedAt }].slice(-TRACK_MAX);
          this.acks.delete(existing.id); // nouvelle position : chacun doit à nouveau accuser réception
        }
        const obj = this.store.putObject({
          id: msg.obj.id || randomUUID(),
          missionId,
          kind: msg.obj.kind,
          geom: msg.obj.geom,
          props: msg.obj.props,
          createdBy: existing?.createdBy ?? user.id,
          createdByCallsign: existing?.createdByCallsign ?? user.callsign,
          track,
          updatedAt: this.now(),
        });
        this.broadcast(missionId, { t: 'obj', obj: this.decorate(obj), by: user.callsign, created: !existing, moved });
        return;
      }
      case 'ack': {
        const existing = this.store.getObject(msg.id);
        if (!existing || existing.missionId !== missionId) throw new ProtocolError('not_found', 'Objet introuvable');
        if (existing.kind !== 'objective') throw new ProtocolError('bad_object', 'Seul un objectif se confirme');
        if (!this.acks.has(msg.id)) this.acks.set(msg.id, new Map());
        const a = { uid: user.id, callsign: user.callsign, ts: this.now() };
        this.acks.get(msg.id).set(user.id, a);
        this.broadcast(missionId, { t: 'ack', id: msg.id, ...a });
        return;
      }
      case 'obj.del': {
        const existing = this.store.getObject(msg.id);
        if (!existing || existing.missionId !== missionId) throw new ProtocolError('not_found', 'Objet introuvable');
        if (user.role !== 'chef' && existing.createdBy !== user.id) {
          throw new ProtocolError('forbidden', 'Seul le créateur ou un chef peut supprimer cet objet');
        }
        this.store.deleteObject(msg.id);
        this.acks.delete(msg.id);
        this.broadcast(missionId, { t: 'obj.del', id: msg.id, by: user.callsign });
        return;
      }
      case 'chat': {
        const m = this.store.addChat({ id: randomUUID(), missionId, uid: user.id, callsign: user.callsign, text: msg.text, ts: this.now() });
        this.broadcast(missionId, { t: 'chat', msg: m });
        return;
      }
      case 'status':
        this.statuses.set(user.id, { code: msg.code, ts: this.now() });
        this.broadcastMember(missionId, user.id);
        return;
      case 'alert': {
        if (msg.on) {
          const a = { uid: user.id, callsign: user.callsign, ts: this.now() };
          this.alerts.set(missionId, a);
          this.broadcast(missionId, { t: 'alert', on: true, ...a, pos: this.positionIn(user.id, missionId) });
        } else {
          const a = this.alerts.get(missionId);
          if (!a) return;
          if (a.uid !== user.id && user.role !== 'chef') throw new ProtocolError('forbidden', "Seul l'émetteur ou un chef lève l'alerte");
          this.alerts.delete(missionId);
          this.broadcast(missionId, { t: 'alert', on: false, uid: a.uid, callsign: a.callsign, by: user.callsign, ts: this.now() });
        }
        return;
      }
      default:
        throw new ProtocolError('unknown_type', 'Type inconnu');
    }
  }

  join(conn, st, missionId) {
    const mission = this.store.getMission(missionId);
    if (!mission) throw new ProtocolError('not_found', 'Mission introuvable');
    if (mission.status !== 'active') throw new ProtocolError('closed', 'Mission clôturée');
    const prev = st.missionId;
    st.missionId = missionId;
    if (prev && prev !== missionId) this.broadcastMember(prev, st.user.id);
    conn.send({
      t: 'snapshot',
      mission,
      objects: this.store.listObjects(missionId).map((o) => this.decorate(o)),
      files: this.store.listFiles(missionId),
      chat: this.store.listChat(missionId),
      members: this.members(missionId),
      trails: this.trailsOf(missionId),
      alert: this.alerts.get(missionId) ? { ...this.alerts.get(missionId), on: true } : null,
      serverTime: this.now(),
    });
    this.broadcastMember(missionId, st.user.id, conn);
  }

  leave(st) {
    const prev = st.missionId;
    st.missionId = null;
    if (prev) this.broadcastMember(prev, st.user.id);
  }

  pointMoved(a, b) {
    if (a?.type !== 'Point' || b?.type !== 'Point') return false;
    const [lon1, lat1] = a.coordinates;
    const [lon2, lat2] = b.coordinates;
    return distance([lat1, lon1], [lat2, lon2]) >= TRACK_MIN_MOVE_M;
  }

  /** Ajoute au message les informations temps réel non stockées (accusés de réception). */
  decorate(obj) {
    if (obj.kind !== 'objective') return obj;
    return { ...obj, acks: [...(this.acks.get(obj.id)?.values() ?? [])] };
  }

  addTrailPoint(userId, pos) {
    let t = this.trails.get(userId);
    if (!t || t.missionId !== pos.missionId) {
      t = { missionId: pos.missionId, pts: [] };
      this.trails.set(userId, t);
    }
    t.pts.push([pos.lat, pos.lon, pos.ts]);
    const cutoff = pos.ts - TRAIL_MS;
    let drop = 0;
    while (drop < t.pts.length && t.pts[drop][2] < cutoff) drop++;
    if (t.pts.length - drop > TRAIL_MAX) drop = t.pts.length - TRAIL_MAX;
    if (drop) t.pts.splice(0, drop);
  }

  trailsOf(missionId) {
    const cutoff = this.now() - TRAIL_MS;
    const out = {};
    for (const [uid, t] of this.trails) {
      if (t.missionId !== missionId) continue;
      const pts = t.pts.filter((p) => p[2] >= cutoff);
      if (pts.length) out[uid] = pts;
    }
    return out;
  }

  positionIn(userId, missionId) {
    const p = this.positions.get(userId);
    return p && p.missionId === missionId ? p : null;
  }

  member(missionId, userId) {
    const user = this.users.get(userId) ?? this.store.getUser(userId);
    if (!user) return null;
    let online = false;
    for (const st of this.conns.values()) if (st.user.id === userId && st.missionId === missionId) online = true;
    return {
      ...publicUser(user),
      online,
      pos: this.positionIn(userId, missionId),
      status: this.statuses.get(userId) ?? null,
    };
  }

  /** Membres d'une mission : connectés, ou dont on connaît une position dans cette mission. */
  members(missionId) {
    const ids = new Set();
    for (const st of this.conns.values()) if (st.missionId === missionId) ids.add(st.user.id);
    for (const [uid, p] of this.positions) if (p.missionId === missionId) ids.add(uid);
    return [...ids].map((id) => this.member(missionId, id)).filter(Boolean);
  }

  broadcastMember(missionId, userId, except) {
    const m = this.member(missionId, userId);
    if (m) this.broadcast(missionId, { t: 'member', member: m }, except);
  }

  broadcast(missionId, msg, except) {
    for (const [conn, st] of this.conns) {
      if (st.missionId === missionId && conn !== except) conn.send(msg);
    }
  }

  /** Appelé par l'API REST quand le dossier ou les fichiers d'une mission changent. */
  notifyMission(mission) {
    this.broadcast(mission.id, { t: 'mission', mission });
    if (mission.status !== 'active') {
      for (const st of this.conns.values()) if (st.missionId === mission.id) st.missionId = null;
      this.alerts.delete(mission.id);
    }
  }

  notifyFile(file) {
    this.broadcast(file.missionId, { t: 'file', file });
  }
}
