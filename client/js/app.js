// Application GTAK : écrans, actions tactiques et synchronisation temps réel.
import { $, h, show, toast, openSheet, closeSheet, openPanel, closePanel, unlockAudio, beep } from './dom.js';
import { api } from './api.js';
import { Connection } from './net.js';
import { MapView, ZONE_ROLES, MARKER_ICONS, BASEMAPS, POST_ARRIVAL_M } from './mapview.js';
import { distance, bearing, cardinal, formatDistance, formatAge } from './geo.js';

const STALE_MS = 60_000; // position grisée au-delà d'une minute
const SEND_MIN_MS = 2_000;
const SEND_MAX_MS = 15_000;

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
};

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
  map.clear();
  if (state.myPos) map.updateMe(state.myPos);
  for (const o of state.objects.values()) renderObject(o);
  renderMembers();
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
  renderMember(m);
  refreshPosts();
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

conn.on('obj', ({ obj, by, created }) => {
  if (obj.missionId !== state.mission?.id) return;
  state.objects.set(obj.id, obj);
  renderObject(obj);
  if (obj.kind === 'objective') {
    updateObjectiveBanner();
    if (created && by !== state.me.callsign) {
      toast(`🎯 Objectif désigné par ${by}`, 'warn');
      beep({ freq: 1200, times: 3, ms: 120, gap: 80 });
      flashBanner();
    }
  } else if (created && by !== state.me.callsign) {
    toast(`${KIND_LABEL[obj.kind]} ajouté par ${by}`);
  }
});

conn.on('obj.del', ({ id }) => {
  const o = state.objects.get(id);
  state.objects.delete(id);
  map.removeObject(id);
  if (o?.kind === 'objective') updateObjectiveBanner();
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
  map.upsertObject(o, { postState: o.kind === 'post' ? postState(o) : undefined });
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

function renderMember(m) {
  if (m.id === state.me.id) return;
  const stale = !m.pos || now() - m.pos.ts > STALE_MS;
  map.upsertMember(m, { stale });
}

function renderMembers() {
  for (const m of state.members.values()) renderMember(m);
  updateBadges();
}

function latestObjective() {
  let best = null;
  for (const o of state.objects.values()) if (o.kind === 'objective' && (!best || o.updatedAt > best.updatedAt)) best = o;
  return best;
}

function updateObjectiveBanner() {
  const o = latestObjective();
  const el = $('#objective-banner');
  if (!o) return show(el, false);
  const target = [o.geom.coordinates[1], o.geom.coordinates[0]];
  let text = `🎯 ${o.props?.label || 'OBJECTIF'}`;
  if (state.myPos) {
    const me = [state.myPos.lat, state.myPos.lon];
    const b = bearing(me, target);
    text += ` — ${formatDistance(distance(me, target))} — ${cardinal(b)} ${Math.round(b)}°`;
  }
  el.textContent = text;
  el.onclick = () => map.center(target, 18);
  show(el, true);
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
  if (panelIs('team')) openTeamPanel();
}, 10_000);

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
  if (first && !latestObjective()) map?.center([pos.lat, pos.lon], 17);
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
  if (force || elapsed >= SEND_MAX_MS || (elapsed >= SEND_MIN_MS && moved >= 3)) {
    conn.send({ t: 'pos', lat: p.lat, lon: p.lon, acc: p.acc, hdg: p.hdg, spd: p.spd });
    state.lastSent = { at: Date.now(), lat: p.lat, lon: p.lon };
  }
}
setInterval(() => maybeSendPosition(), 5000);

function onGeoError(err) {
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

function designateObjective(latlng) {
  const geom = latlng ? { type: 'Point', coordinates: [latlng.lng, latlng.lat] } : null;
  const done = (g) => {
    putObject('objective', g, { label: 'OBJECTIF' });
    toast('🎯 Objectif transmis');
  };
  if (geom) done(geom);
  else drawMode('point', "Touchez la carte pour placer l'objectif", done);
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

function openObjectSheet(id) {
  const o = state.objects.get(id);
  if (!o) return;
  const canDelete = isChef() || o.createdBy === state.me.id;
  const label = h('input', { value: o.props?.label || '', maxlength: 80, placeholder: 'Nom' });
  const note = h('textarea', { maxlength: 500, rows: 3, placeholder: 'Note' }, o.props?.note || '');
  const fields = [h('label', {}, 'Nom', label), h('label', {}, 'Note', note)];
  const extra = {};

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
  openSheet(KIND_LABEL[o.kind], [
    h('div', { class: 'form' }, fields),
    h('div', { class: 'row' },
      h('button', { class: 'btn', onclick: () => { closeSheet(); map.center(anchor); } }, 'Centrer'),
      canDelete && h('button', { class: 'btn danger', onclick: del }, 'Supprimer'),
      h('button', { class: 'btn primary', onclick: save }, 'Enregistrer'),
    ),
  ]);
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
  openSheet(m.callsign, [h('div', { class: 'form' }, lines), h('div', { class: 'row' }, m.pos && h('button', { class: 'btn', onclick: () => { closeSheet(); map.center([m.pos.lat, m.pos.lon]); } }, 'Centrer'))]);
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
    if (state.myPos) map.center([state.myPos.lat, state.myPos.lon], 18);
    else toast('Position GPS pas encore disponible');
  });
  $('#backdrop').addEventListener('click', closeSheet);
  setupAlertButton();
  const saved = localStorage.getItem('gtak.callsign');
  if (saved) $('#login-callsign').value = saved;
}

wire();
boot();
