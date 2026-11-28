// Application GTAK : écrans, actions tactiques et synchronisation temps réel.
import { $, h, show, toast, openSheet, closeSheet, openPanel, closePanel, unlockAudio, beep } from './dom.js';
import { api } from './api.js';
import { Connection } from './net.js';
import { MapView, ZONE_ROLES, MARKER_ICONS, BASEMAPS, POST_ARRIVAL_M, OBJECTIVE_TYPES } from './mapview.js';
import { distance, bearing, cardinal, formatDistance, formatAge, destination } from './geo.js';
import { Compass } from './compass.js';

const FRESH_MS = 20_000; // position « fraîche »
const STALE_MS = 60_000; // au-delà : position perdue (grisée)
const TRAIL_MS = 10 * 60_000; // longueur des traces affichées

// Cadence d'envoi de ma position. « Intervention » : quasi temps réel, consomme plus de batterie.
const CADENCES = {
  normal: { label: 'Normale', minMs: 3_000, minMove: 3, maxMs: 15_000, tick: 5_000 },
  intervention: { label: 'Intervention (1 s)', minMs: 1_000, minMove: 1, maxMs: 5_000, tick: 1_000 },
};

const pref = (k, d) => {
  try {
    const v = localStorage.getItem(`gtak.${k}`);
    return v === null ? d : JSON.parse(v);
  } catch {
    return d;
  }
};
const setPref = (k, v) => localStorage.setItem(`gtak.${k}`, JSON.stringify(v));

const STATUS = {
  en_route: { label: 'En route', color: '#a3a3a3' },
  en_place: { label: 'En place', color: '#22c55e' },
  engage: { label: 'Engagé', color: '#f59e0b' },
  ras: { label: 'RAS', color: '#38bdf8' },
  renfort: { label: 'Besoin renfort', color: '#ef4444' },
  termine: { label: 'Terminé', color: '#737373' },
};

const QUICK_MESSAGES = ['En place', 'RAS', 'Mouvement en cours', 'Contact visuel objectif', 'Besoin renfort', 'Fin de mission'];

const BRIEF_FIELDS = [
  ['adresse', 'Adresse / lieu', 'input'],
  ['dateHeure', 'Date et heure (H)', 'input'],
  ['objectif', 'Objectif / personne(s)', 'textarea'],
  ['lieux', 'Configuration des lieux, accès', 'textarea'],
  ['dangers', 'Dangers (armes, chiens, tiers…)', 'textarea'],
  ['equipes', 'Répartition des équipes', 'textarea'],
  ['consignes', 'Consignes / conduite à tenir', 'textarea'],
  ['transmissions', 'Transmissions / indicatifs', 'textarea'],
];

const KIND_LABEL = { objective: 'Objectif', marker: 'Point', zone: 'Zone', post: 'Poste', overlay: 'Plan' };

const state = {
  me: null,
  mission: null,
  files: [],
  objects: new Map(),
  members: new Map(),
  chat: [],
  unread: 0,
  myPos: null,
  lastSent: null,
  alert: null,
  geoWatch: null,
  wakeLock: null,
  serverOffset: 0,
  trails: new Map(), // uid -> [[lat, lon, ts]]
  follow: null, // null | 'me' | uid
  selectedObjective: null,
  heading: null, // cap boussole du téléphone
  showTrails: pref('trails', true),
  showSight: pref('sight', true),
  cadence: pref('cadence', 'normal'),
};

const compass = new Compass();
compass.addEventListener('heading', (e) => {
  state.heading = e.detail;
  updateObjectiveBanner();
  aimUpdate?.();
});

const conn = new Connection();
let map = null;

const uuid = () => (crypto.randomUUID ? crypto.randomUUID() : Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join(''));
const now = () => Date.now() + state.serverOffset;
const isChef = () => state.me?.role === 'chef';

// ============================================================ Écrans
function showScreen(name) {
  for (const s of document.querySelectorAll('.screen')) show(s, s.id === `screen-${name}`);
  if (name === 'map') map?.invalidate();
}

async function boot() {
  document.addEventListener('pointerdown', unlockAudio, { capture: true });
  if (!window.isSecureContext) show($('#insecure-warning'), true);
  $('#login-form').addEventListener('submit', onLogin);
  try {
    const { user } = await api.me();
    state.me = user;
    await gotoMissions();
  } catch {
    showScreen('login');
  }
}

async function onLogin(e) {
  e.preventDefault();
  const callsign = $('#login-callsign').value;
  const code = $('#login-code').value;
  try {
    const { user } = await api.login(callsign, code);
    state.me = user;
    $('#login-code').value = '';
    localStorage.setItem('gtak.callsign', user.callsign);
    await gotoMissions();
  } catch (err) {
    toast(err.message, 'error');
  }
}

async function gotoMissions() {
  showScreen('missions');
  conn.connect();
  $('#missions-me').textContent = `${state.me.callsign} · ${state.me.role === 'chef' ? 'Chef' : 'Membre'}`;
  const list = $('#missions-list');
  list.replaceChildren(h('p', { class: 'muted' }, 'Chargement…'));
  try {
    const { missions } = await api.missions();
    const active = missions.filter((m) => m.status === 'active');
    list.replaceChildren(
      ...(active.length
        ? active.map((m) =>
            h('button', { class: 'mission-card', onclick: () => openMission(m) }, h('strong', {}, m.name), h('span', { class: 'muted' }, m.brief?.adresse || 'Adresse non renseignée'), h('span', { class: 'muted small' }, m.brief?.dateHeure || '')),
          )
        : [h('p', { class: 'muted' }, isChef() ? 'Aucune mission active. Créez-en une.' : 'Aucune mission active. Un chef doit en créer une.')]),
    );
  } catch (err) {
    if (err.status === 401) return showScreen('login');
    list.replaceChildren(h('p', { class: 'error' }, err.message));
  }
  show($('#mission-create'), isChef());
}

async function onCreateMission(e) {
  e.preventDefault();
  const name = $('#mission-name').value.trim();
  try {
    const { mission } = await api.createMission(name);
    $('#mission-name').value = '';
    await openMission(mission);
  } catch (err) {
    toast(err.message, 'error');
  }
}

async function logout() {
  closeSheet();
  leaveMission();
  conn.disconnect();
  await api.logout().catch(() => {});
  state.me = null;
  showScreen('login');
}

// ============================================================ Mission
async function openMission(m) {
  state.mission = m;
  $('#mission-title').textContent = m.name;
  showScreen('map');
  if (!map) {
    map = new MapView($('#map'), {
      onLongPress: onMapLongPress,
      onObjectTap: openObjectSheet,
      onMemberTap: openMemberSheet,
      onUserPan: () => setFollow(null),
      fileUrl: api.fileUrl,
    });
  }
  map.clear();
  map.invalidate();
  conn.connect();
  conn.join(m.id);
  startGeolocation();
  requestWakeLock();
}

function leaveMission() {
  if (!state.mission) return;
  conn.leave();
  stopGeolocation();
  state.mission = null;
  state.objects.clear();
  state.members.clear();
  state.chat = [];
  state.alert = null;
  state.trails.clear();
  state.follow = null;
  state.selectedObjective = null;
  hideDesignationCard();
  hideAlertOverlay();
  closePanel();
  map?.clear();
}

// ============================================================ Messages du serveur
conn.on('status', ({ online }) => {
  $('#conn-dot').className = `conn-dot ${online ? 'on' : 'off'}`;
  $('#conn-dot').title = online ? 'Connecté' : 'Déconnecté — reconnexion…';
});

conn.on('welcome', (m) => {
  state.serverOffset = m.serverTime - Date.now();
});

conn.on('error', (m) => {
  toast(m.message || m.code, 'error');
  if (m.code === 'closed' || m.code === 'not_found') {
    leaveMission();
    gotoMissions();
  }
});

conn.on('snapshot', (s) => {
  if (s.mission.id !== state.mission?.id) return;
  state.mission = s.mission;
  state.files = s.files;
  state.objects = new Map(s.objects.map((o) => [o.id, o]));
  state.members = new Map(s.members.map((m) => [m.id, m]));
  state.chat = s.chat;
  state.serverOffset = s.serverTime - Date.now();
  const myTrail = state.trails.get(state.me.id);
  state.trails = new Map(Object.entries(s.trails || {}));
  if (myTrail) state.trails.set(state.me.id, myTrail); // ma trace vient de mon GPS, plus précise
  if (!state.objects.has(state.selectedObjective)) state.selectedObjective = null;
  map.clear();
  if (state.myPos) map.updateMe(state.myPos);
  for (const o of state.objects.values()) renderObject(o);
  renderMembers();
  renderTrails();
  // Recentrage initial : objectif, sinon ma position.
  const objective = latestObjective();
  if (objective) map.center([objective.geom.coordinates[1], objective.geom.coordinates[0]], 17);
  else if (state.myPos) map.center([state.myPos.lat, state.myPos.lon], 17);
  if (s.alert && s.alert.uid !== state.me.id) showAlertOverlay(s.alert);
  setMyAlertButton(s.alert?.uid === state.me.id);
  updateObjectiveBanner();
  updateBadges();
});

conn.on('pos', (p) => {
  if (p.uid === state.me.id) return; // ma position vient de mon GPS
  const m = state.members.get(p.uid);
  if (!m) return;
  m.pos = p;
  m.online = true;
  addTrailPoint(p.uid, p.lat, p.lon, p.ts);
  renderMember(m);
  renderTrail(p.uid);
  refreshPosts();
  if (state.follow === p.uid) map.panTo([p.lat, p.lon]);
});

conn.on('member', ({ member }) => {
  const prev = state.members.get(member.id);
  state.members.set(member.id, member);
  if (member.id === state.me.id) return;
  renderMember(member);
  if (prev?.status?.code !== member.status?.code && member.status) {
    const st = STATUS[member.status.code];
    toast(`${member.callsign} : ${st.label}`, member.status.code === 'renfort' ? 'error' : 'info');
    if (member.status.code === 'renfort') beep({ freq: 660, times: 2 });
  }
  if (panelIs('team')) openTeamPanel();
});

conn.on('obj', ({ obj, by, created, moved }) => {
  if (obj.missionId !== state.mission?.id) return;
  state.objects.set(obj.id, obj);
  const fromOther = by !== state.me.callsign;
  if (obj.kind !== 'objective') {
    renderObject(obj);
    if (created && fromOther) toast(`${KIND_LABEL[obj.kind]} ajouté par ${by}`);
    return;
  }
  if (created || moved) state.selectedObjective = obj.id; // la dernière désignation devient l'objectif guidé
  renderObjectives();
  updateObjectiveBanner();
  if (fromOther && (created || moved)) {
    showDesignationCard(obj, by, created ? 'Nouvel objectif' : 'Objectif déplacé');
    beep({ freq: 1200, times: 3, ms: 120, gap: 80 });
    flashBanner();
  }
  refreshObjectiveSheet(obj.id);
});

conn.on('obj.del', ({ id }) => {
  const o = state.objects.get(id);
  state.objects.delete(id);
  map.removeObject(id);
  if (o?.kind === 'objective') {
    if (state.selectedObjective === id) state.selectedObjective = null;
    hideDesignationCard(id);
    renderObjectives();
    updateObjectiveBanner();
  }
});

conn.on('ack', (a) => {
  const o = state.objects.get(a.id);
  if (!o) return;
  o.acks = [...(o.acks || []).filter((x) => x.uid !== a.uid), { uid: a.uid, callsign: a.callsign, ts: a.ts }];
  if (a.uid === state.me.id) hideDesignationCard(a.id);
  else if (o.createdBy === state.me.id) toast(`✔ ${a.callsign} : objectif reçu`);
  updateObjectiveBanner();
  refreshObjectiveSheet(a.id);
});

conn.on('chat', ({ msg }) => {
  if (msg.missionId !== state.mission?.id) return;
  state.chat.push(msg);
  if (panelIs('chat')) appendChat(msg, true);
  else if (msg.uid !== state.me.id) {
    state.unread += 1;
    toast(`💬 ${msg.callsign} : ${msg.text}`);
    beep({ freq: 990 });
  }
  updateBadges();
});

conn.on('alert', (a) => {
  if (a.on) {
    state.alert = a;
    if (a.uid === state.me.id) setMyAlertButton(true);
    else showAlertOverlay(a);
  } else {
    state.alert = null;
    setMyAlertButton(false);
    hideAlertOverlay();
    toast(`Alerte ${a.callsign} levée par ${a.by}`);
  }
});

conn.on('mission', ({ mission }) => {
  if (mission.id !== state.mission?.id) return;
  state.mission = mission;
  $('#mission-title').textContent = mission.name;
  if (mission.status !== 'active') {
    toast('Mission clôturée', 'warn');
    leaveMission();
    gotoMissions();
    return;
  }
  if (panelIs('brief')) openBriefPanel();
});

conn.on('file', ({ file }) => {
  if (file.missionId !== state.mission?.id) return;
  state.files.push(file);
  if (panelIs('brief')) openBriefPanel();
});

// ============================================================ Rendu
function renderObject(o) {
  const extra = { postState: o.kind === 'post' ? postState(o) : undefined };
  if (o.kind === 'objective') {
    extra.selected = o.id === selectedObjective()?.id;
    const age = now() - o.updatedAt;
    if (o.track?.length && age > 30_000) extra.ageText = `vu il y a ${formatAge(age)}`;
  }
  map.upsertObject(o, extra);
}

function renderObjectives() {
  for (const o of state.objects.values()) if (o.kind === 'objective') renderObject(o);
}

function memberPos(uid) {
  if (uid === state.me.id) return state.myPos;
  return state.members.get(uid)?.pos ?? null;
}

function postState(o) {
  const uid = o.props?.assignee;
  if (!uid) return 'libre';
  const p = memberPos(uid);
  if (!p) return 'affecte';
  const d = distance([p.lat, p.lon], [o.geom.coordinates[1], o.geom.coordinates[0]]);
  return d <= POST_ARRIVAL_M ? 'tenu' : 'affecte';
}

function refreshPosts() {
  for (const o of state.objects.values()) if (o.kind === 'post' && o.props?.assignee) renderObject(o);
}

function freshnessOf(m) {
  if (!m.pos) return { freshness: 'lost', age: Infinity };
  const age = now() - m.pos.ts;
  if (!m.online || age > STALE_MS) return { freshness: 'lost', age };
  return { freshness: age > FRESH_MS ? 'old' : 'fresh', age };
}

function renderMember(m) {
  if (m.id === state.me.id) return;
  const { freshness, age } = freshnessOf(m);
  const ageText = !m.online ? `hors ligne ${formatAge(age)}` : freshness === 'fresh' ? '' : formatAge(age);
  map.upsertMember(m, { freshness, ageText, followed: state.follow === m.id });
}

function renderMembers() {
  for (const m of state.members.values()) renderMember(m);
  updateBadges();
}

// ----- Traces -----
function addTrailPoint(uid, lat, lon, ts) {
  let pts = state.trails.get(uid);
  if (!pts) state.trails.set(uid, (pts = []));
  const last = pts[pts.length - 1];
  if (last && distance([last[0], last[1]], [lat, lon]) < 2) return;
  pts.push([lat, lon, ts]);
  const cutoff = now() - TRAIL_MS;
  while (pts.length && pts[0][2] < cutoff) pts.shift();
}

function renderTrail(uid) {
  if (!map) return;
  map.setTrail(uid, state.trails.get(uid), { isMe: uid === state.me.id, visible: state.showTrails });
}

function renderTrails() {
  for (const uid of state.trails.keys()) renderTrail(uid);
}

// ----- Suivi (carte centrée sur une personne) -----
function setFollow(target) {
  if (state.follow === target) return;
  const prev = state.follow;
  state.follow = target;
  map?.following(Boolean(target));
  $('#btn-locate').classList.toggle('active', target === 'me');
  const chip = $('#follow-chip');
  if (target && target !== 'me') {
    chip.querySelector('span').textContent = `Suivi : ${state.members.get(target)?.callsign ?? '?'}`;
    show(chip, true);
  } else show(chip, false);
  for (const uid of [prev, target]) {
    const m = uid && uid !== 'me' && state.members.get(uid);
    if (m) renderMember(m);
  }
  const p = target === 'me' ? state.myPos : target && state.members.get(target)?.pos;
  if (p) map.center([p.lat, p.lon], Math.max(map.map.getZoom(), 17));
}

function objectivesSorted() {
  return [...state.objects.values()].filter((o) => o.kind === 'objective').sort((a, b) => b.updatedAt - a.updatedAt);
}

function latestObjective() {
  return objectivesSorted()[0] ?? null;
}

/** Objectif guidé : celui choisi, sinon le plus récent. */
function selectedObjective() {
  return state.objects.get(state.selectedObjective) ?? latestObjective();
}

function selectObjective(id) {
  state.selectedObjective = id;
  renderObjectives();
  updateObjectiveBanner();
}

function cycleObjective(step) {
  const list = objectivesSorted();
  if (list.length < 2) return;
  const i = list.findIndex((o) => o.id === selectedObjective()?.id);
  selectObjective(list[(i + step + list.length) % list.length].id);
}

const objTarget = (o) => [o.geom.coordinates[1], o.geom.coordinates[0]];

/** Nombre de membres en ligne qui ont confirmé / qui devraient confirmer (hors désignateur). */
function ackCount(o) {
  const expected = [...state.members.values()].filter((m) => m.online && m.id !== o.createdBy);
  const acked = new Set((o.acks || []).map((a) => a.uid));
  return { done: expected.filter((m) => acked.has(m.id)).length, total: expected.length };
}

/** Mouvement estimé d'un objectif mobile à partir de ses deux dernières positions. */
function objectiveMotion(o) {
  const last = o.track?.[o.track.length - 1];
  if (!last) return null;
  const a = [last.c[1], last.c[0]];
  const b = objTarget(o);
  const dt = (o.updatedAt - last.ts) / 1000;
  const d = distance(a, b);
  if (dt <= 0 || d < 1) return null;
  return { hdg: bearing(a, b), speedKmh: (d / dt) * 3.6 };
}

function updateObjectiveBanner() {
  const o = selectedObjective();
  const el = $('#objective-banner');
  if (!o) {
    map?.setSightLine(null);
    return show(el, false);
  }
  const target = objTarget(o);
  const type = OBJECTIVE_TYPES[o.props?.type] || OBJECTIVE_TYPES.principal;
  const count = objectivesSorted().length;
  const parts = [];
  let arrowDeg = null;
  if (state.myPos) {
    const me = [state.myPos.lat, state.myPos.lon];
    const b = bearing(me, target);
    parts.push(formatDistance(distance(me, target)), `${cardinal(b)} ${Math.round(b)}°`);
    // Flèche : relative au cap du téléphone si la boussole est active, sinon orientée nord en haut.
    const ref = state.heading ?? (state.myPos.spd > 1 && state.myPos.hdg != null ? state.myPos.hdg : null);
    arrowDeg = ref == null ? b : (b - ref + 360) % 360;
    map?.setSightLine(state.showSight ? me : null, state.showSight ? target : null);
  } else map?.setSightLine(null);
  if (o.track?.length && now() - o.updatedAt > 30_000) parts.push(`vu il y a ${formatAge(now() - o.updatedAt)}`);
  const ack = ackCount(o);
  el.replaceChildren(
    count > 1 ? h('button', { class: 'nav', 'aria-label': 'Objectif précédent', onclick: (e) => { e.stopPropagation(); cycleObjective(-1); } }, '‹') : h('span'),
    h('span', { class: `arrow${state.heading == null ? ' north' : ''}`, style: arrowDeg == null ? { visibility: 'hidden' } : { transform: `rotate(${arrowDeg}deg)` } }, '▲'),
    h('span', { class: 'grow' },
      h('strong', {}, `${type.glyph === '✛' ? '🎯' : type.glyph} ${o.props?.label || 'OBJECTIF'}`),
      h('span', { class: 'sub' }, [parts.join(' — '), ack.total ? ` · ✔ ${ack.done}/${ack.total}` : ''].join('')),
    ),
    h('button', { class: `nav${state.heading != null ? ' on' : ''}`, 'aria-label': 'Boussole', onclick: async (e) => {
      e.stopPropagation();
      if (compass.running) { compass.stop(); state.heading = null; updateObjectiveBanner(); return; }
      if (!(await compass.start()) || !(await compass.waitForHeading())) {
        compass.stop();
        toast('Boussole indisponible sur cet appareil', 'error');
      }
      else toast('Boussole activée : la flèche indique où se tourner');
    } }, '🧭'),
    count > 1 ? h('button', { class: 'nav', 'aria-label': 'Objectif suivant', onclick: (e) => { e.stopPropagation(); cycleObjective(1); } }, '›') : h('span'),
  );
  el.onclick = () => openObjectSheet(o.id);
  show(el, true);
}

// ----- Carte « nouvel objectif » avec bouton REÇU -----
let designationTimer = null;
function showDesignationCard(o, by, title) {
  const card = $('#designation-card');
  const type = OBJECTIVE_TYPES[o.props?.type] || OBJECTIVE_TYPES.principal;
  card.dataset.id = o.id;
  card.replaceChildren(
    h('div', { class: 'grow' }, h('strong', {}, `🎯 ${title} : ${o.props?.label || ''} (${type.label})`), h('div', { class: 'muted small' }, `par ${by}`)),
    h('button', { class: 'btn primary', onclick: () => { conn.send({ t: 'ack', id: o.id }, { queue: true }); hideDesignationCard(); map.center(objTarget(o)); } }, 'REÇU'),
  );
  show(card, true);
  clearTimeout(designationTimer);
  designationTimer = setTimeout(() => hideDesignationCard(), 30_000);
}

function hideDesignationCard(id) {
  const card = $('#designation-card');
  if (id && card.dataset.id !== id) return;
  show(card, false);
}

function flashBanner() {
  const el = $('#objective-banner');
  el.classList.remove('flash');
  void el.offsetWidth;
  el.classList.add('flash');
}

function updateBadges() {
  const online = [...state.members.values()].filter((m) => m.online).length;
  $('#team-count').textContent = String(online);
  const badge = $('#chat-badge');
  badge.textContent = state.unread > 9 ? '9+' : String(state.unread);
  show(badge, state.unread > 0);
}

// Les positions vieillissent même sans message : on rafraîchit l'affichage régulièrement.
setInterval(() => {
  if (!state.mission) return;
  renderMembers();
  renderObjectives();
  updateObjectiveBanner();
  if (panelIs('team')) openTeamPanel();
}, 5_000);

// ============================================================ Géolocalisation
function startGeolocation() {
  if (state.geoWatch != null || !navigator.geolocation) {
    if (!navigator.geolocation) toast('Géolocalisation indisponible', 'error');
    return;
  }
  state.geoWatch = navigator.geolocation.watchPosition(onGeo, onGeoError, { enableHighAccuracy: true, maximumAge: 2000, timeout: 20000 });
}

function stopGeolocation() {
  if (state.geoWatch != null) navigator.geolocation.clearWatch(state.geoWatch);
  state.geoWatch = null;
}

function onGeo(p) {
  const c = p.coords;
  const pos = {
    lat: c.latitude,
    lon: c.longitude,
    acc: Number.isFinite(c.accuracy) ? Math.min(c.accuracy, 100000) : undefined,
    hdg: Number.isFinite(c.heading) && c.heading >= 0 ? c.heading : undefined,
    spd: Number.isFinite(c.speed) && c.speed >= 0 ? c.speed : undefined,
    ts: now(),
  };
  const first = !state.myPos;
  state.myPos = pos;
  map?.updateMe(pos);
  addTrailPoint(state.me.id, pos.lat, pos.lon, pos.ts);
  renderTrail(state.me.id);
  if (state.follow === 'me') map?.panTo([pos.lat, pos.lon]);
  if (first && !latestObjective()) map?.center([pos.lat, pos.lon], 17);
  aimUpdate?.();
  updateObjectiveBanner();
  refreshPosts();
  maybeSendPosition();
}

function maybeSendPosition(force = false) {
  const p = state.myPos;
  if (!p || !state.mission) return;
  const last = state.lastSent;
  const elapsed = last ? Date.now() - last.at : Infinity;
  const moved = last ? distance([last.lat, last.lon], [p.lat, p.lon]) : Infinity;
  const c = CADENCES[state.cadence] || CADENCES.normal;
  if (force || elapsed >= c.maxMs || (elapsed >= c.minMs && moved >= c.minMove)) {
    conn.send({ t: 'pos', lat: p.lat, lon: p.lon, acc: p.acc, hdg: p.hdg, spd: p.spd });
    state.lastSent = { at: Date.now(), lat: p.lat, lon: p.lon };
  }
}
let sendTimer = null;
function applyCadence() {
  clearInterval(sendTimer);
  sendTimer = setInterval(() => maybeSendPosition(), (CADENCES[state.cadence] || CADENCES.normal).tick);
}
applyCadence();

let lastGeoErrorToast = 0;
function onGeoError(err) {
  // Les micro-coupures GPS sont fréquentes : un seul message par minute, sauf refus d'autorisation.
  if (err.code !== 1 && Date.now() - lastGeoErrorToast < 60_000) return;
  lastGeoErrorToast = Date.now();
  const msg = { 1: 'Localisation refusée : autorisez-la dans Réglages > Safari > Position.', 2: 'Position indisponible', 3: 'Délai GPS dépassé' }[err.code] || err.message;
  toast(msg, 'error');
}

async function requestWakeLock() {
  try {
    state.wakeLock = await navigator.wakeLock?.request('screen');
  } catch {
    /* non supporté */
  }
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && state.mission) {
    requestWakeLock();
    maybeSendPosition(true);
  }
});

// ============================================================ Actions tactiques
function putObject(kind, geom, props = {}, id = uuid()) {
  conn.send({ t: 'obj.put', obj: { id, kind, geom, props } }, { queue: true });
  return id;
}

function drawMode(shape, hint, onDone) {
  closeSheet();
  const bar = $('#draw-bar');
  const hintEl = $('#draw-hint');
  const finishBtn = $('#draw-finish');
  show(bar, true);
  show(finishBtn, shape === 'polygon');
  const end = () => show(bar, false);
  const finish = map.startDraw(shape, {
    onProgress: (n) => {
      hintEl.textContent = typeof hint === 'function' ? hint(n) : hint;
      finishBtn.disabled = n < 3;
    },
    onDone: (geom) => {
      end();
      onDone(geom);
    },
  });
  finishBtn.onclick = () => finish();
  $('#draw-cancel').onclick = () => {
    map.cancelDraw();
    end();
  };
}

function nextObjectiveLabel() {
  let n = 1;
  const used = new Set(objectivesSorted().map((o) => o.props?.label));
  while (used.has(`O${n}`)) n++;
  return `O${n}`;
}

const pointGeom = (lat, lon) => ({ type: 'Point', coordinates: [Number(lon.toFixed(7)), Number(lat.toFixed(7))] });

/** Crée un objectif, ou déplace un objectif existant (existing), sur la géométrie donnée. */
function sendObjective(geom, { type = 'principal', existing = null } = {}) {
  if (existing) {
    conn.send({ t: 'obj.put', obj: { id: existing.id, kind: 'objective', geom, props: existing.props } }, { queue: true });
    toast(`🎯 ${existing.props?.label || 'Objectif'} déplacé`);
    return existing.id;
  }
  const id = putObject('objective', geom, { label: nextObjectiveLabel(), type });
  state.selectedObjective = id;
  toast('🎯 Objectif transmis');
  return id;
}

/** Les trois façons de placer un objectif : toucher la carte, ma position, pointage boussole. */
function placeObjective(method, opts = {}) {
  if (method === 'map') return drawMode('point', opts.existing ? `Touchez la nouvelle position de ${opts.existing.props?.label || "l'objectif"}` : "Touchez la carte pour placer l'objectif", (g) => sendObjective(g, opts));
  if (method === 'me') {
    if (!state.myPos) return toast('Position GPS pas encore disponible', 'error');
    return sendObjective(pointGeom(state.myPos.lat, state.myPos.lon), opts);
  }
  if (method === 'aim') return openAimSheet(opts);
}

function designateObjective(latlng) {
  if (latlng) return sendObjective(pointGeom(latlng.lat, latlng.lng));
  let type = 'principal';
  const typeBtns = Object.entries(OBJECTIVE_TYPES).map(([k, t]) =>
    h('button', { class: `chip${k === type ? ' active' : ''}`, 'data-type': k, onclick: (e) => {
      type = k;
      for (const btn of e.currentTarget.parentNode.children) btn.classList.toggle('active', btn.dataset.type === k);
    } }, `${t.glyph} ${t.label}`),
  );
  openSheet('Désigner un objectif', [
    h('div', { class: 'chips' }, typeBtns),
    h('div', { class: 'grid3' },
      h('button', { class: 'big-btn danger', onclick: () => placeObjective('map', { type }) }, '👆 Toucher la carte'),
      h('button', { class: 'big-btn', onclick: () => { closeSheet(); placeObjective('me', { type }); } }, '📍 Sur ma position'),
      h('button', { class: 'big-btn', onclick: () => placeObjective('aim', { type }) }, '🧭 Pointer'),
    ),
    h('p', { class: 'muted small' }, 'Astuce : un appui long sur la carte désigne directement un objectif à cet endroit.'),
  ]);
}

// ----- Pointage : viser avec le téléphone + distance estimée -----
let aimUpdate = null;

async function openAimSheet(opts = {}) {
  if (!state.myPos) return toast('Position GPS nécessaire pour pointer', 'error');
  // Appelé depuis un toucher : la demande d'autorisation iOS est possible ici.
  const hasCompass = (await compass.start()) && (await compass.waitForHeading());
  let dist = pref('aimDist', 50);
  let manualBrg = state.heading ?? 0;
  let locked = null; // cap figé par l'utilisateur
  const brgOf = () => locked ?? (hasCompass && state.heading != null ? state.heading : manualBrg);
  const headingEl = h('div', { class: 'aim-heading' });
  const distInput = h('input', { type: 'number', inputmode: 'numeric', min: 1, max: 5000, value: dist });
  const brgInput = h('input', { type: 'number', inputmode: 'numeric', min: 0, max: 359, value: Math.round(manualBrg) });
  const lockBtn = h('button', { class: 'btn' }, 'Figer le cap');
  const target = () => destination([state.myPos.lat, state.myPos.lon], brgOf(), dist);
  aimUpdate = () => {
    const b = brgOf();
    headingEl.textContent = `${Math.round(b)}° ${cardinal(b)}${locked != null ? ' (figé)' : hasCompass && state.heading != null ? '' : ' (saisi)'} — ${formatDistance(dist)}`;
    map.setAim([state.myPos.lat, state.myPos.lon], target());
  };
  distInput.addEventListener('input', () => {
    dist = Math.max(1, Math.min(5000, Number(distInput.value) || 1));
    aimUpdate();
  });
  brgInput.addEventListener('input', () => {
    manualBrg = ((Number(brgInput.value) || 0) % 360 + 360) % 360;
    locked = null;
    aimUpdate();
  });
  lockBtn.onclick = () => {
    locked = locked == null ? brgOf() : null;
    lockBtn.textContent = locked == null ? 'Figer le cap' : 'Libérer le cap';
    aimUpdate();
  };
  const refit = () => map.fitAim([state.myPos.lat, state.myPos.lon], target());
  const setDist = (d) => {
    dist = d;
    distInput.value = d;
    aimUpdate();
    refit();
  };
  distInput.addEventListener('change', refit);
  brgInput.addEventListener('change', refit);
  const end = () => {
    aimUpdate = null;
    map.setAim(null);
  };
  openSheet('Pointer un objectif', [
    h('p', { class: 'muted small' }, hasCompass
      ? "Tenez le téléphone à plat, le haut vers l'objectif. Figez le cap, puis indiquez la distance estimée."
      : 'Boussole indisponible : saisissez le cap (en degrés) et la distance.'),
    headingEl,
    h('div', { class: 'form' },
      !hasCompass && h('label', {}, 'Cap (°)', brgInput),
      h('label', {}, 'Distance estimée (m)', distInput),
    ),
    h('div', { class: 'chips' }, [10, 25, 50, 100, 200, 500].map((d) => h('button', { class: 'chip', onclick: () => setDist(d) }, `${d} m`))),
    h('div', { class: 'row' },
      hasCompass && lockBtn,
      h('button', { class: 'btn primary', onclick: () => {
        const [lat, lon] = target();
        setPref('aimDist', dist);
        end();
        closeSheet();
        sendObjective(pointGeom(lat, lon), opts);
      } }, opts.existing ? 'Déplacer ici' : "Placer l'objectif"),
    ),
  ], { onClose: end, compact: true });
  aimUpdate();
  refit();
}

function placeMarker(icon, latlng) {
  const done = (geom) => {
    const id = putObject('marker', geom, { icon });
    setTimeout(() => openObjectSheet(id), 300);
  };
  if (latlng) done({ type: 'Point', coordinates: [latlng.lng, latlng.lat] });
  else drawMode('point', `Touchez la carte : ${MARKER_ICONS[icon].label}`, done);
}

function nextPostLabel() {
  let n = 1;
  const used = new Set([...state.objects.values()].filter((o) => o.kind === 'post').map((o) => o.props?.label));
  while (used.has(`P${n}`)) n++;
  return `P${n}`;
}

function placePost(latlng) {
  const done = (geom) => {
    const id = putObject('post', geom, { label: nextPostLabel(), assignee: null });
    setTimeout(() => openObjectSheet(id), 300);
  };
  if (latlng) done({ type: 'Point', coordinates: [latlng.lng, latlng.lat] });
  else drawMode('point', 'Touchez la carte pour placer le poste', done);
}

function openZoneSheet() {
  let role = 'bouclage';
  const roleBtns = Object.entries(ZONE_ROLES).map(([k, r]) =>
    h('button', { class: `chip${k === role ? ' active' : ''}`, style: { borderColor: r.color }, 'data-role': k, onclick: (e) => {
      role = k;
      for (const b of e.currentTarget.parentNode.children) b.classList.toggle('active', b.dataset.role === k);
    } }, r.label),
  );
  const shapes = [
    ['circle', '◯ Cercle', 'Touchez le centre, puis le bord'],
    ['rect', '▭ Rectangle', 'Touchez deux coins opposés'],
    ['polygon', '⬠ Polygone', (n) => `Touchez les sommets (${n}) puis « Terminer »`],
  ];
  openSheet('Encadrer une zone', [
    h('div', { class: 'chips' }, roleBtns),
    h('div', { class: 'grid3' }, shapes.map(([shape, label, hint]) =>
      h('button', { class: 'big-btn', onclick: () => drawMode(shape, hint, (geom) => {
        const id = putObject('zone', geom, { role });
        setTimeout(() => openObjectSheet(id), 300);
      }) }, label),
    )),
  ]);
}

function openPointSheet(latlng) {
  openSheet(latlng ? 'Placer ici' : 'Placer un point', [
    h('div', { class: 'grid3' }, [
      h('button', { class: 'big-btn danger', onclick: () => { closeSheet(); designateObjective(latlng); } }, '🎯 Objectif'),
      h('button', { class: 'big-btn', onclick: () => { closeSheet(); placePost(latlng); } }, '🅿 Poste'),
      ...Object.entries(MARKER_ICONS).map(([k, m]) => h('button', { class: 'big-btn', onclick: () => { closeSheet(); placeMarker(k, latlng); } }, `${m.glyph} ${m.label}`)),
    ]),
  ]);
}

function onMapLongPress(latlng) {
  beep({ freq: 700, ms: 60 });
  openPointSheet(latlng);
}

function openStatusSheet() {
  const mine = state.members.get(state.me.id)?.status?.code;
  openSheet('Mon statut', h('div', { class: 'grid2' }, Object.entries(STATUS).map(([code, s]) =>
    h('button', { class: `big-btn${mine === code ? ' active' : ''}`, style: { borderColor: s.color }, onclick: () => {
      conn.send({ t: 'status', code }, { queue: true });
      closeSheet();
      toast(`Statut : ${s.label}`);
    } }, s.label),
  )));
}

function objectAnchor(o) {
  if (o.geom.type === 'Point') return [o.geom.coordinates[1], o.geom.coordinates[0]];
  if (o.geom.type === 'Circle') return [o.geom.center[1], o.geom.center[0]];
  if (o.geom.type === 'Bounds') return [(o.geom.sw[1] + o.geom.ne[1]) / 2, (o.geom.sw[0] + o.geom.ne[0]) / 2];
  const ring = o.geom.coordinates[0];
  return [ring.reduce((s, p) => s + p[1], 0) / ring.length, ring.reduce((s, p) => s + p[0], 0) / ring.length];
}

const sheetIs = (name) => !$('#sheet').classList.contains('hidden') && $('#sheet').dataset.name === name;

/** Informations temps réel d'un objectif (accusés, mouvement), mises à jour sans rouvrir la fiche. */
function objectiveLive(o) {
  const acked = new Set((o.acks || []).map((a) => a.uid));
  const others = [...state.members.values()].filter((m) => m.online && m.id !== o.createdBy);
  const lines = [];
  if (others.length) {
    lines.push(h('p', {}, h('strong', {}, `Reçu ${others.filter((m) => acked.has(m.id)).length}/${others.length}`)));
    lines.push(h('div', { class: 'chips' }, others.map((m) => h('span', { class: `chip static${acked.has(m.id) ? ' ok' : ''}` }, `${acked.has(m.id) ? '✔' : '…'} ${m.callsign}`))));
  }
  const motion = objectiveMotion(o);
  if (o.track?.length) {
    lines.push(h('p', {}, `Objectif mobile : ${o.track.length + 1} positions · vu il y a ${formatAge(now() - o.updatedAt)}`));
    if (motion) lines.push(h('p', {}, `Dernier déplacement : vers ${cardinal(motion.hdg)} (${Math.round(motion.hdg)}°), ≈ ${Math.round(motion.speedKmh)} km/h`));
  }
  return lines;
}

function refreshObjectiveSheet(id) {
  const o = state.objects.get(id);
  const live = $('#obj-live');
  if (o && live && sheetIs(`obj:${id}`)) live.replaceChildren(...objectiveLive(o));
}

function openObjectSheet(id) {
  const o = state.objects.get(id);
  if (!o) return;
  const canDelete = isChef() || o.createdBy === state.me.id;
  const label = h('input', { value: o.props?.label || '', maxlength: 80, placeholder: 'Nom' });
  const note = h('textarea', { maxlength: 500, rows: 3, placeholder: 'Note' }, o.props?.note || '');
  const fields = [h('label', {}, 'Nom', label), h('label', {}, 'Note', note)];
  const extra = {};

  const actions = [];
  if (o.kind === 'objective') {
    const sel = h('select', {}, Object.entries(OBJECTIVE_TYPES).map(([k, t]) => h('option', { value: k, selected: (o.props.type || 'principal') === k }, `${t.glyph} ${t.label}`)));
    extra.type = () => sel.value;
    fields.unshift(h('div', { id: 'obj-live' }, objectiveLive(o)));
    fields.push(h('label', {}, "Type d'objectif", sel));
    const isSelected = selectedObjective()?.id === o.id;
    actions.push(
      h('h3', {}, "Mettre à jour la position (objectif mobile)"),
      h('div', { class: 'grid3' },
        h('button', { class: 'big-btn', onclick: () => placeObjective('map', { existing: o }) }, '👆 Carte'),
        h('button', { class: 'big-btn', onclick: () => { closeSheet(); placeObjective('me', { existing: o }); } }, '📍 Ma position'),
        h('button', { class: 'big-btn', onclick: () => placeObjective('aim', { existing: o }) }, '🧭 Pointer'),
      ),
      h('div', { class: 'row' },
        !(o.acks || []).some((a) => a.uid === state.me.id) && o.createdBy !== state.me.id && h('button', { class: 'btn primary', onclick: () => conn.send({ t: 'ack', id: o.id }, { queue: true }) }, '✔ REÇU'),
        h('button', { class: 'btn', disabled: isSelected, onclick: () => { selectObjective(o.id); closeSheet(); } }, isSelected ? 'Objectif guidé ✔' : 'Guider vers cet objectif'),
      ),
    );
  }
  if (o.kind === 'zone') {
    const sel = h('select', {}, Object.entries(ZONE_ROLES).map(([k, r]) => h('option', { value: k, selected: o.props.role === k }, r.label)));
    extra.role = () => sel.value;
    fields.push(h('label', {}, 'Type de zone', sel));
    if (o.geom.type === 'Circle') fields.push(h('p', { class: 'muted' }, `Rayon : ${formatDistance(o.geom.radius)}`));
  }
  if (o.kind === 'post') {
    const members = [...state.members.values()];
    if (!members.some((m) => m.id === state.me.id)) members.unshift({ id: state.me.id, callsign: state.me.callsign });
    const sel = h('select', {}, h('option', { value: '' }, '— Non affecté —'), members.map((m) => h('option', { value: m.id, selected: o.props.assignee === m.id }, m.callsign)));
    extra.assignee = () => sel.value || null;
    const st = postState(o);
    fields.push(h('label', {}, 'Affecté à', sel), h('p', { class: `post-state ${st}` }, { libre: 'Poste libre', affecte: 'Affecté — pas encore en place', tenu: 'Poste tenu ✔' }[st]));
  }
  if (o.kind === 'marker') {
    const sel = h('select', {}, Object.entries(MARKER_ICONS).map(([k, m]) => h('option', { value: k, selected: o.props.icon === k }, `${m.glyph} ${m.label}`)));
    extra.icon = () => sel.value;
    fields.push(h('label', {}, 'Type', sel));
  }
  if (o.kind === 'overlay') {
    const range = h('input', { type: 'range', min: 0.1, max: 1, step: 0.05, value: o.props.opacity ?? 0.8 });
    range.addEventListener('input', () => map.objects.get(o.id)?.layer.setOpacity(Number(range.value)));
    extra.opacity = () => Number(range.value);
    extra.fileId = () => o.props.fileId;
    fields.push(h('label', {}, 'Opacité', range), h('button', { class: 'btn', onclick: () => {
      const cur = map.objects.get(o.id)?.layer;
      const img = cur?.getElement?.();
      const aspect = img?.naturalWidth && img?.naturalHeight ? img.naturalWidth / img.naturalHeight : 1;
      conn.send({ t: 'obj.put', obj: { id: o.id, kind: 'overlay', geom: map.viewBounds(0.7, aspect), props: { ...o.props, opacity: Number(range.value) } } });
      closeSheet();
    } }, 'Recaler sur la vue actuelle'));
  }

  const anchor = objectAnchor(o);
  if (state.myPos) {
    const me = [state.myPos.lat, state.myPos.lon];
    const b = bearing(me, anchor);
    fields.push(h('p', { class: 'muted' }, `À ${formatDistance(distance(me, anchor))} — ${cardinal(b)} ${Math.round(b)}°`));
  }
  fields.push(h('p', { class: 'muted small' }, `Créé par ${o.createdByCallsign || '?'} · modifié il y a ${formatAge(now() - o.updatedAt)}`));

  const save = () => {
    const props = { ...o.props, label: label.value.trim() || undefined, note: note.value.trim() || undefined };
    for (const [k, get] of Object.entries(extra)) props[k] = get();
    conn.send({ t: 'obj.put', obj: { id: o.id, kind: o.kind, geom: o.geom, props } }, { queue: true });
    closeSheet();
  };
  const del = () => {
    if (!confirm(`Supprimer ${KIND_LABEL[o.kind].toLowerCase()} « ${o.props?.label || ''} » ?`)) return;
    conn.send({ t: 'obj.del', id: o.id }, { queue: true });
    closeSheet();
  };
  openSheet(o.kind === 'objective' ? `Objectif ${o.props?.label || ''}` : KIND_LABEL[o.kind], [
    h('div', { class: 'form' }, fields),
    actions,
    h('div', { class: 'row' },
      h('button', { class: 'btn', onclick: () => { closeSheet(); map.center(anchor); } }, 'Centrer'),
      canDelete && h('button', { class: 'btn danger', onclick: del }, 'Supprimer'),
      h('button', { class: 'btn primary', onclick: save }, 'Enregistrer'),
    ),
  ], { name: `obj:${o.id}` });
}

function openMemberSheet(uid) {
  const m = state.members.get(uid);
  if (!m) return;
  const lines = [h('p', {}, `Statut : ${m.status ? STATUS[m.status.code].label : '—'}`), h('p', {}, m.online ? 'En ligne' : 'Hors ligne')];
  if (m.pos) {
    lines.push(h('p', { class: 'muted' }, `Position il y a ${formatAge(now() - m.pos.ts)}${m.pos.acc ? ` (±${Math.round(m.pos.acc)} m)` : ''}`));
    if (state.myPos) {
      const me = [state.myPos.lat, state.myPos.lon];
      const b = bearing(me, [m.pos.lat, m.pos.lon]);
      lines.push(h('p', {}, `À ${formatDistance(distance(me, [m.pos.lat, m.pos.lon]))} — ${cardinal(b)} ${Math.round(b)}°`));
    }
  }
  const trail = state.trails.get(uid);
  if (trail?.length > 1) {
    let d = 0;
    for (let i = 1; i < trail.length; i++) d += distance(trail[i - 1], trail[i]);
    lines.push(h('p', { class: 'muted small' }, `Parcouru sur les ${formatAge(now() - trail[0][2])} dernières : ${formatDistance(d)}`));
  }
  if (m.pos?.spd != null && m.pos.spd > 0.5) lines.push(h('p', {}, `En mouvement : ${(m.pos.spd * 3.6).toFixed(1).replace('.', ',')} km/h${m.pos.hdg != null ? ` vers ${cardinal(m.pos.hdg)}` : ''}`));
  const following = state.follow === uid;
  openSheet(m.callsign, [
    h('div', { class: 'form' }, lines),
    h('div', { class: 'row' },
      m.pos && h('button', { class: 'btn', onclick: () => { closeSheet(); map.center([m.pos.lat, m.pos.lon]); } }, 'Centrer'),
      m.pos && h('button', { class: `btn${following ? '' : ' primary'}`, onclick: () => { closeSheet(); setFollow(following ? null : uid); } }, following ? 'Arrêter le suivi' : '👁 Suivre'),
    ),
  ]);
}

// ============================================================ Alerte
let alertHoldTimer = null;
let alertBeepTimer = null;

function setupAlertButton() {
  const btn = $('#btn-alert');
  const cancel = () => {
    clearTimeout(alertHoldTimer);
    btn.classList.remove('arming');
  };
  btn.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    if (btn.classList.contains('mine')) {
      conn.send({ t: 'alert', on: false }, { queue: true });
      return;
    }
    btn.classList.add('arming');
    alertHoldTimer = setTimeout(() => {
      btn.classList.remove('arming');
      conn.send({ t: 'alert', on: true }, { queue: true });
      maybeSendPosition(true);
      beep({ freq: 500, times: 2 });
      toast('🚨 ALERTE ENVOYÉE', 'error');
    }, 1500);
  });
  for (const ev of ['pointerup', 'pointerleave', 'pointercancel']) btn.addEventListener(ev, cancel);
}

function setMyAlertButton(on) {
  const btn = $('#btn-alert');
  btn.classList.toggle('mine', on);
  btn.textContent = on ? 'FIN ALERTE' : 'ALERTE';
}

function showAlertOverlay(a) {
  const el = $('#alert-overlay');
  const where = a.pos && state.myPos ? `${formatDistance(distance([state.myPos.lat, state.myPos.lon], [a.pos.lat, a.pos.lon]))} — ${cardinal(bearing([state.myPos.lat, state.myPos.lon], [a.pos.lat, a.pos.lon]))}` : '';
  el.replaceChildren(
    h('div', { class: 'alert-box' },
      h('div', { class: 'alert-title' }, '🚨 ALERTE'),
      h('div', { class: 'alert-who' }, a.callsign),
      where && h('div', {}, where),
      h('div', { class: 'row' },
        h('button', { class: 'btn', onclick: () => { stopAlertBeep(); show(el, false); const p = state.members.get(a.uid)?.pos || a.pos; if (p) map.center([p.lat, p.lon], 18); } }, 'Voir sur la carte'),
        h('button', { class: 'btn', onclick: () => { stopAlertBeep(); show(el, false); } }, 'Acquitter'),
        isChef() && h('button', { class: 'btn danger', onclick: () => conn.send({ t: 'alert', on: false }) }, "Lever l'alerte"),
      ),
    ),
  );
  show(el, true);
  stopAlertBeep();
  beep({ freq: 1000, times: 4, ms: 150, gap: 100 });
  alertBeepTimer = setInterval(() => beep({ freq: 1000, times: 4, ms: 150, gap: 100 }), 2500);
}

function stopAlertBeep() {
  clearInterval(alertBeepTimer);
  alertBeepTimer = null;
}

function hideAlertOverlay() {
  stopAlertBeep();
  show($('#alert-overlay'), false);
}

// ============================================================ Panneaux
const panelIs = (name) => !$('#panel').classList.contains('hidden') && $('#panel').dataset.name === name;

function setPanel(name, title, content, opts) {
  openPanel(title, content, opts);
  $('#panel').dataset.name = name;
}

function chatLine(msg) {
  const mine = msg.uid === state.me.id;
  return h('div', { class: `chat-msg${mine ? ' mine' : ''}` },
    h('div', { class: 'meta' }, `${mine ? 'Moi' : msg.callsign} · ${new Date(msg.ts).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}`),
    h('div', {}, msg.text),
  );
}

function appendChat(msg, scroll) {
  const list = $('#chat-list');
  if (!list) return;
  list.append(chatLine(msg));
  if (scroll) list.scrollTop = list.scrollHeight;
}

function openChatPanel() {
  state.unread = 0;
  updateBadges();
  const input = h('input', { placeholder: 'Message…', maxlength: 500, enterkeyhint: 'send' });
  const send = (text) => {
    const t = (text ?? input.value).trim();
    if (!t) return;
    conn.send({ t: 'chat', text: t }, { queue: true });
    input.value = '';
  };
  input.addEventListener('keydown', (e) => e.key === 'Enter' && send());
  setPanel('chat', 'Messages', [
    h('div', { id: 'chat-list', class: 'chat-list' }, state.chat.map(chatLine)),
    h('div', { class: 'chips quick' }, QUICK_MESSAGES.map((q) => h('button', { class: 'chip', onclick: () => send(q) }, q))),
    h('div', { class: 'chat-input' }, input, h('button', { class: 'btn primary', onclick: () => send() }, 'Envoyer')),
  ]);
  const list = $('#chat-list');
  list.scrollTop = list.scrollHeight;
}

function openTeamPanel() {
  const members = [...state.members.values()].sort((a, b) => Number(b.online) - Number(a.online) || a.callsign.localeCompare(b.callsign));
  const rows = members.map((m) => {
    const isMe = m.id === state.me.id;
    const pos = isMe ? state.myPos : m.pos;
    const st = m.status ? STATUS[m.status.code] : null;
    let dist = '';
    if (!isMe && pos && state.myPos) dist = formatDistance(distance([state.myPos.lat, state.myPos.lon], [pos.lat, pos.lon]));
    const age = pos ? formatAge(now() - pos.ts) : 'pas de position';
    return h('button', { class: 'team-row', onclick: () => { if (pos) { closePanel(); map.center([pos.lat, pos.lon]); } } },
      h('span', { class: `dot ${m.online ? 'on' : 'off'}` }),
      h('span', { class: 'grow' }, h('strong', {}, m.callsign + (isMe ? ' (moi)' : '')), h('span', { class: 'muted small' }, `${m.role === 'chef' ? 'Chef · ' : ''}${age}`)),
      st && h('span', { class: 'status-pill', style: { background: st.color } }, st.label),
      h('span', { class: 'muted' }, dist),
    );
  });
  setPanel('team', `Équipe (${members.filter((m) => m.online).length} en ligne)`, rows.length ? rows : h('p', { class: 'muted' }, 'Personne dans la mission pour le moment.'));
}

function openBriefPanel() {
  const m = state.mission;
  const editable = isChef();
  const inputs = {};
  const fields = BRIEF_FIELDS.map(([key, label, type]) => {
    const value = m.brief?.[key] || '';
    const el = type === 'input' ? h('input', { value, maxlength: 2000, readonly: !editable }) : h('textarea', { rows: 3, maxlength: 2000, readonly: !editable }, value);
    inputs[key] = el;
    return h('label', {}, label, el);
  });
  const save = async () => {
    const brief = {};
    for (const [k, el] of Object.entries(inputs)) brief[k] = el.value;
    try {
      await api.updateMission(m.id, { brief });
      toast('Dossier enregistré');
    } catch (err) {
      toast(err.message, 'error');
    }
  };
  const upload = h('input', { type: 'file', accept: 'image/jpeg,image/png,image/webp,application/pdf', class: 'hidden' });
  upload.addEventListener('change', async () => {
    const f = upload.files[0];
    if (!f) return;
    try {
      toast('Envoi en cours…');
      await api.upload(m.id, f);
      toast('Fichier ajouté');
    } catch (err) {
      toast(err.message, 'error');
    }
    upload.value = '';
  });
  const files = state.files.map((f) => {
    const isImg = f.mime.startsWith('image/');
    return h('div', { class: 'file-row' },
      isImg ? h('img', { src: api.fileUrl(f.id), alt: '', loading: 'lazy' }) : h('span', { class: 'file-ico' }, 'PDF'),
      h('a', { href: api.fileUrl(f.id), target: '_blank', rel: 'noopener', class: 'grow' }, f.name),
      isImg && h('button', { class: 'btn small', onclick: () => placeOverlay(f) }, 'Sur la carte'),
    );
  });
  setPanel('brief', "Dossier d'intervention", [
    h('div', { class: 'form' }, fields),
    editable && h('button', { class: 'btn primary block', onclick: save }, 'Enregistrer le dossier'),
    h('h3', {}, 'Photos et plans'),
    h('div', { class: 'files' }, files.length ? files : h('p', { class: 'muted' }, 'Aucun fichier.')),
    h('button', { class: 'btn block', onclick: () => upload.click() }, '+ Ajouter photo / plan / PDF'),
    upload,
    editable && h('button', { class: 'btn danger block', onclick: closeMission }, 'Clôturer la mission'),
  ]);
}

function placeOverlay(file) {
  const img = new Image();
  img.onload = () => {
    putObject('overlay', map.viewBounds(0.7, img.naturalWidth / img.naturalHeight), { fileId: file.id, label: file.name, opacity: 0.8 });
    closePanel();
    toast('Plan posé au centre de la vue. Touchez-le pour régler.');
  };
  img.onerror = () => toast('Image illisible', 'error');
  img.src = api.fileUrl(file.id);
}

async function closeMission() {
  if (!confirm('Clôturer la mission pour tout le monde ?')) return;
  try {
    await api.updateMission(state.mission.id, { status: 'closed' });
  } catch (err) {
    toast(err.message, 'error');
  }
}

function openMoreSheet() {
  openSheet('Menu', [
    h('div', { class: 'grid2' },
      h('button', { class: 'big-btn', onclick: () => { closeSheet(); openTeamPanel(); } }, '👥 Équipe'),
      h('button', { class: 'big-btn', onclick: () => { closeSheet(); openBriefPanel(); } }, '📁 Dossier'),
      h('button', { class: 'big-btn', onclick: () => { closeSheet(); placePost(); } }, '🅿 Poste'),
      h('button', { class: 'big-btn', onclick: () => { document.body.classList.toggle('discret'); closeSheet(); } }, '🌙 Mode discret'),
    ),
    h('h3', {}, 'Suivi'),
    h('div', { class: 'chips' },
      h('button', { class: `chip${state.showTrails ? ' active' : ''}`, onclick: () => { state.showTrails = !state.showTrails; setPref('trails', state.showTrails); renderTrails(); closeSheet(); } }, '〰 Traces'),
      h('button', { class: `chip${state.showSight ? ' active' : ''}`, onclick: () => { state.showSight = !state.showSight; setPref('sight', state.showSight); updateObjectiveBanner(); closeSheet(); } }, '⤏ Ligne de visée'),
    ),
    h('p', { class: 'muted small' }, 'Envoi de ma position :'),
    h('div', { class: 'chips' }, Object.entries(CADENCES).map(([k, c]) => h('button', { class: `chip${state.cadence === k ? ' active' : ''}`, onclick: () => { state.cadence = k; setPref('cadence', k); applyCadence(); maybeSendPosition(true); closeSheet(); toast(`Cadence : ${c.label}`); } }, c.label))),
    h('h3', {}, 'Fond de carte'),
    h('div', { class: 'chips' }, Object.entries(BASEMAPS).map(([k, b]) => h('button', { class: `chip${map.basemapKey === k ? ' active' : ''}`, onclick: () => { map.setBasemap(k); closeSheet(); } }, b.name))),
    h('div', { class: 'row' },
      h('button', { class: 'btn', onclick: () => { closeSheet(); leaveMission(); gotoMissions(); } }, 'Quitter la mission'),
      h('button', { class: 'btn danger', onclick: logout }, 'Déconnexion'),
    ),
  ]);
}

// ============================================================ Branchements
function wire() {
  $('#mission-create').addEventListener('submit', onCreateMission);
  $('#btn-logout').addEventListener('click', logout);
  $('#btn-back').addEventListener('click', () => { leaveMission(); gotoMissions(); });
  $('#btn-objective').addEventListener('click', () => designateObjective());
  $('#btn-zone').addEventListener('click', openZoneSheet);
  $('#btn-point').addEventListener('click', () => openPointSheet());
  $('#btn-status').addEventListener('click', openStatusSheet);
  $('#btn-chat').addEventListener('click', openChatPanel);
  $('#btn-more').addEventListener('click', openMoreSheet);
  $('#btn-team').addEventListener('click', openTeamPanel);
  $('#btn-locate').addEventListener('click', () => {
    if (!state.myPos) return toast('Position GPS pas encore disponible');
    setFollow(state.follow === 'me' ? null : 'me');
  });
  $('#follow-chip button').addEventListener('click', () => setFollow(null));
  $('#backdrop').addEventListener('click', closeSheet);
  setupAlertButton();
  const saved = localStorage.getItem('gtak.callsign');
  if (saved) $('#login-callsign').value = saved;
}

wire();
boot();
