// Affichage cartographique GTAK (Leaflet) : fonds de carte, équipe, objets tactiques, dessin.
import * as L from '/vendor/leaflet/leaflet-src.esm.js';
import { distance, bearing } from './geo.js';

const IGN = (layer, format) =>
  `https://data.geopf.fr/wmts?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0&LAYER=${layer}&STYLE=normal&TILEMATRIXSET=PM&FORMAT=${format}&TILEMATRIX={z}&TILEROW={y}&TILECOL={x}`;

// Fond par défaut : OpenStreetMap. Les fonds IGN restent disponibles dans ☰ Plus.
export const DEFAULT_BASEMAP = 'osm';

export const BASEMAPS = {
  osm: { name: 'OpenStreetMap', make: () => L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxNativeZoom: 19, maxZoom: 21, referrerPolicy: 'strict-origin', attribution: '© <a href="https://www.openstreetmap.org/copyright">contributeurs OpenStreetMap</a>' }) },
  plan: { name: 'Plan IGN', make: () => L.tileLayer(IGN('GEOGRAPHICALGRIDSYSTEMS.PLANIGNV2', 'image/png'), { maxNativeZoom: 19, maxZoom: 21, attribution: '© IGN' }) },
  ortho: { name: 'Photo aérienne IGN', make: () => L.tileLayer(IGN('ORTHOIMAGERY.ORTHOPHOTOS', 'image/jpeg'), { maxNativeZoom: 19, maxZoom: 21, attribution: '© IGN' }) },
};

export const ZONE_ROLES = {
  bouclage: { label: 'Bouclage', color: '#3b82f6' },
  exclusion: { label: 'Exclusion', color: '#ef4444' },
  regroupement: { label: 'Regroupement', color: '#22c55e' },
};

export const MARKER_ICONS = {
  point: { label: 'Point', glyph: '📍' },
  vehicule: { label: 'Véhicule', glyph: '🚗' },
  acces: { label: 'Accès', glyph: '🚪' },
  danger: { label: 'Danger', glyph: '⚠️' },
  chien: { label: 'Chien', glyph: '🐕' },
  camera: { label: 'Caméra', glyph: '📷' },
};

export const OBJECTIVE_TYPES = {
  principal: { label: 'Principal', glyph: '✛' },
  personne: { label: 'Personne', glyph: '🧍' },
  vehicule: { label: 'Véhicule', glyph: '🚘' },
};

export const POST_ARRIVAL_M = 20; // un poste est « tenu » si l'affecté est à moins de 20 m

const ll = ([lon, lat]) => [lat, lon];
const lonlat = (p) => [Number(p.lng.toFixed(7)), Number(p.lat.toFixed(7))];

function divIcon(className, html, size = [36, 36]) {
  return L.divIcon({ className, html, iconSize: size, iconAnchor: [size[0] / 2, size[1] / 2] });
}

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

export class MapView {
  constructor(el, { onLongPress, onObjectTap, onMemberTap, onUserPan, fileUrl }) {
    const saved = JSON.parse(localStorage.getItem('gtak.view') || 'null');
    this.map = L.map(el, { zoomControl: false, tapHold: true, maxZoom: 21 }).setView(saved?.c ?? [46.6, 2.4], saved?.z ?? 6);
    L.control.scale({ imperial: false, position: 'bottomleft' }).addTo(this.map);
    this.overlayPane = L.layerGroup().addTo(this.map);
    this.trailPane = L.layerGroup().addTo(this.map);
    this.objectPane = L.layerGroup().addTo(this.map);
    this.guidePane = L.layerGroup().addTo(this.map);
    this.memberPane = L.layerGroup().addTo(this.map);
    this.trails = new Map(); // uid -> polyline
    this.sightLine = null;
    this.aimLayer = null;
    this.objects = new Map(); // id -> { obj, layer }
    this.members = new Map(); // uid -> marker
    this.me = null;
    this.handlers = { onLongPress, onObjectTap, onMemberTap };
    this.fileUrl = fileUrl;
    this.draw = null;
    this.setBasemap(localStorage.getItem('gtak.basemap') || DEFAULT_BASEMAP);
    this.map.on('contextmenu', (e) => !this.draw && onLongPress?.(e.latlng));
    this.map.on('dragstart', () => onUserPan?.());
    this.map.on('moveend', () => {
      const c = this.map.getCenter();
      localStorage.setItem('gtak.view', JSON.stringify({ c: [c.lat, c.lng], z: this.map.getZoom() }));
    });
  }

  setBasemap(key) {
    if (!BASEMAPS[key]) key = DEFAULT_BASEMAP;
    this.basemap?.remove();
    this.basemap = BASEMAPS[key].make().addTo(this.map);
    this.basemapKey = key;
    localStorage.setItem('gtak.basemap', key);
  }

  invalidate() {
    this.map.invalidateSize();
  }

  center(latlng, zoom) {
    this.map.setView(latlng, zoom ?? Math.max(this.map.getZoom(), 17));
  }

  // ----- Moi -----
  updateMe(pos) {
    const latlng = [pos.lat, pos.lon];
    if (!this.me) {
      this.meAcc = L.circle(latlng, { radius: pos.acc || 0, color: '#38bdf8', weight: 1, fillOpacity: 0.08, interactive: false }).addTo(this.memberPane);
      this.me = L.marker(latlng, { icon: divIcon('gt-me', '<div class="dot"></div>', [22, 22]), zIndexOffset: 1000, interactive: false }).addTo(this.memberPane);
    } else {
      this.me.setLatLng(latlng);
      this.meAcc.setLatLng(latlng).setRadius(pos.acc || 0);
    }
  }

  // ----- Équipe -----
  /** freshness : 'fresh' (< 20 s), 'old' (< 60 s), 'lost' (au-delà ou hors ligne) ; ageText affiché si pas frais. */
  upsertMember(m, { freshness = 'fresh', ageText = '', followed = false }) {
    if (!m.pos) return this.removeMember(m.id);
    const latlng = [m.pos.lat, m.pos.lon];
    const statusCls = m.status?.code === 'renfort' ? ' renfort' : '';
    const moving = m.pos.spd != null && m.pos.spd > 0.5;
    const html = `<div class="mk ${freshness}${statusCls}${followed ? ' followed' : ''}">${
      m.pos.hdg != null && moving ? `<i class="hdg" style="transform:rotate(${m.pos.hdg}deg)"></i>` : ''
    }</div><span class="lbl">${esc(m.callsign)}${ageText ? `<em> · ${esc(ageText)}</em>` : ''}</span>`;
    let mk = this.members.get(m.id);
    if (!mk) {
      mk = L.marker(latlng, { zIndexOffset: 500 }).addTo(this.memberPane);
      mk.on('click', () => this.handlers.onMemberTap?.(m.id));
      this.members.set(m.id, mk);
    }
    mk.setLatLng(latlng);
    mk.setIcon(divIcon('gt-member', html, [26, 26]));
  }

  removeMember(uid) {
    this.members.get(uid)?.remove();
    this.members.delete(uid);
    this.trails.get(uid)?.remove();
    this.trails.delete(uid);
  }

  // ----- Traces (chemin parcouru) -----
  setTrail(uid, pts, { isMe = false, visible = true } = {}) {
    let line = this.trails.get(uid);
    if (!visible || !pts || pts.length < 2) {
      line?.remove();
      this.trails.delete(uid);
      return;
    }
    const latlngs = pts.map((p) => [p[0], p[1]]);
    if (!line) {
      line = L.polyline(latlngs, { color: isMe ? '#38bdf8' : '#60a5fa', weight: 3, opacity: 0.55, dashArray: '2 6', lineCap: 'round', interactive: false }).addTo(this.trailPane);
      this.trails.set(uid, line);
    } else line.setLatLngs(latlngs);
  }

  clearTrails() {
    this.trailPane.clearLayers();
    this.trails.clear();
  }

  // ----- Guidage -----
  /** Ligne de visée entre moi et l'objectif sélectionné. */
  setSightLine(from, to) {
    if (!from || !to) {
      this.sightLine?.remove();
      this.sightLine = null;
      return;
    }
    if (!this.sightLine) this.sightLine = L.polyline([from, to], { color: '#f87171', weight: 2, opacity: 0.9, dashArray: '10 8', interactive: false }).addTo(this.guidePane);
    else this.sightLine.setLatLngs([from, to]);
  }

  /** Aperçu du pointage : de ma position vers le point visé. */
  setAim(from, to) {
    this.aimLayer?.remove();
    this.aimLayer = null;
    if (!from || !to) return;
    this.aimLayer = L.layerGroup([
      L.polyline([from, to], { color: '#f59e0b', weight: 3, interactive: false }),
      L.circleMarker(to, { radius: 9, color: '#fff', weight: 3, fillColor: '#f59e0b', fillOpacity: 1, interactive: false }),
    ]).addTo(this.guidePane);
  }

  /** Cadre la carte sur la visée, dans la moitié haute de l'écran (le bas est occupé par le panneau). */
  fitAim(from, to) {
    const h = this.map.getSize().y;
    this.map.fitBounds(L.latLngBounds([from, to]), { paddingTopLeft: [40, 150], paddingBottomRight: [40, Math.round(h * 0.5) + 20], maxZoom: 19 });
  }

  following(on) {
    this.map.getContainer().classList.toggle('following', on);
  }

  panTo(latlng) {
    this.map.panTo(latlng, { animate: true, duration: 0.5 });
  }

  clear() {
    for (const { layer } of this.objects.values()) layer.remove();
    this.objects.clear();
    this.memberPane.clearLayers();
    this.members.clear();
    this.clearTrails();
    this.setSightLine(null);
    this.setAim(null);
    this.me = null;
    this.cancelDraw();
  }

  // ----- Objets tactiques -----
  upsertObject(obj, extra = {}) {
    this.removeObject(obj.id);
    const layer = this.buildLayer(obj, extra);
    if (!layer) return;
    layer.on('click', (e) => {
      if (this.draw) return;
      L.DomEvent.stopPropagation(e);
      this.handlers.onObjectTap?.(obj.id);
    });
    (obj.kind === 'overlay' ? this.overlayPane : this.objectPane).addLayer(layer);
    this.objects.set(obj.id, { obj, layer });
  }

  buildLayer(obj, { postState, selected, ageText }) {
    const p = obj.props || {};
    const label = esc(p.label || '');
    switch (obj.kind) {
      case 'objective': {
        const type = OBJECTIVE_TYPES[p.type] || OBJECTIVE_TYPES.principal;
        const cur = ll(obj.geom.coordinates);
        const marker = L.marker(cur, {
          icon: divIcon(
            `gt-objective ${p.type || 'principal'}${selected ? ' selected' : ''}`,
            `<div class="ring"></div><div class="cross">${type.glyph}</div><span class="lbl">${label || 'OBJECTIF'}${ageText ? `<em> · ${esc(ageText)}</em>` : ''}</span>`,
            [48, 48],
          ),
          zIndexOffset: selected ? 900 : 800,
        });
        const track = obj.track || [];
        if (!track.length) return marker;
        // Objectif mobile : trajectoire en pointillés, positions passées et flèche de direction.
        const pts = [...track.map((t) => ll(t.c)), cur];
        const group = L.featureGroup([
          L.polyline(pts, { color: '#ef4444', weight: 3, opacity: 0.8, dashArray: '6 6', interactive: false }),
          ...track.map((t, i) => L.circleMarker(ll(t.c), { radius: 3 + (i / track.length) * 2, color: '#ef4444', weight: 1, fillOpacity: 0.3 + (0.5 * i) / track.length, interactive: false })),
          marker,
        ]);
        const prev = pts[pts.length - 2];
        const brg = bearing(prev, cur);
        const mid = [(prev[0] + cur[0]) / 2, (prev[1] + cur[1]) / 2];
        group.addLayer(L.marker(mid, { icon: divIcon('gt-arrow', `<i style="transform:rotate(${brg}deg)">▲</i>`, [20, 20]), interactive: false }));
        return group;
      }
      case 'marker': {
        const icon = MARKER_ICONS[p.icon] || MARKER_ICONS.point;
        return L.marker(ll(obj.geom.coordinates), { icon: divIcon('gt-marker', `<div class="g">${icon.glyph}</div>${label ? `<span class="lbl">${label}</span>` : ''}`, [34, 34]) });
      }
      case 'post':
        return L.marker(ll(obj.geom.coordinates), {
          icon: divIcon(`gt-post ${postState || 'libre'}`, `<div class="sq">${label || 'P'}</div>`, [34, 34]),
          zIndexOffset: 300,
        });
      case 'zone': {
        const role = ZONE_ROLES[p.role] || ZONE_ROLES.bouclage;
        const style = { color: role.color, weight: 3, fillOpacity: 0.12, dashArray: p.role === 'exclusion' ? '8 6' : null };
        const shape = obj.geom.type === 'Circle' ? L.circle(ll(obj.geom.center), { radius: obj.geom.radius, ...style }) : L.polygon(obj.geom.coordinates[0].map(ll), style);
        shape.bindTooltip(`${esc(role.label)}${label ? ' · ' + label : ''}`, { permanent: true, direction: 'center', className: 'gt-zone-label' });
        return shape;
      }
      case 'overlay': {
        const b = obj.geom;
        return L.imageOverlay(this.fileUrl(p.fileId), [ll(b.sw), ll(b.ne)], { opacity: p.opacity ?? 0.8, interactive: true });
      }
      default:
        return null;
    }
  }

  removeObject(id) {
    this.objects.get(id)?.layer.remove();
    this.objects.delete(id);
  }

  viewBounds(fraction = 0.6, aspect = 1) {
    // Emprise centrée couvrant `fraction` de la vue, avec le rapport largeur/hauteur demandé (en mètres).
    const b = this.map.getBounds();
    const c = b.getCenter();
    const wM = distance([c.lat, b.getWest()], [c.lat, b.getEast()]) * fraction;
    const hM = distance([b.getSouth(), c.lng], [b.getNorth(), c.lng]) * fraction;
    let w = wM;
    let hgt = w / aspect;
    if (hgt > hM) {
      hgt = hM;
      w = hgt * aspect;
    }
    const dLat = (hgt / 2 / 111_320);
    const dLon = (w / 2 / (111_320 * Math.cos((c.lat * Math.PI) / 180)));
    return { type: 'Bounds', sw: [c.lng - dLon, c.lat - dLat].map((n) => Number(n.toFixed(7))), ne: [c.lng + dLon, c.lat + dLat].map((n) => Number(n.toFixed(7))) };
  }

  // ----- Dessin -----
  /**
   * shape : 'point' | 'circle' | 'rect' | 'polygon'
   * onProgress(nbPoints) ; onDone(geom) ; renvoie une fonction finish() (utile pour le polygone).
   */
  startDraw(shape, { onProgress, onDone }) {
    this.cancelDraw();
    const pts = [];
    const tmp = L.layerGroup().addTo(this.map);
    const redraw = () => {
      tmp.clearLayers();
      if (shape === 'polygon' && pts.length >= 2) L.polygon(pts, { color: '#f59e0b', weight: 2, dashArray: '4 4', fillOpacity: 0.1, interactive: false }).addTo(tmp);
      if (shape === 'circle' && pts.length === 1) L.circleMarker(pts[0], { radius: 3, color: '#f59e0b' }).addTo(tmp);
      for (const p of pts) L.circleMarker(p, { radius: 6, color: '#fff', weight: 2, fillColor: '#f59e0b', fillOpacity: 1, interactive: false }).addTo(tmp);
      onProgress?.(pts.length);
    };
    const finish = () => {
      let geom = null;
      if (shape === 'point' && pts.length >= 1) geom = { type: 'Point', coordinates: lonlat(pts[0]) };
      if (shape === 'circle' && pts.length >= 2) geom = { type: 'Circle', center: lonlat(pts[0]), radius: Math.max(1, Math.round(distance([pts[0].lat, pts[0].lng], [pts[1].lat, pts[1].lng]))) };
      if (shape === 'rect' && pts.length >= 2) {
        const [a, b] = pts;
        geom = { type: 'Polygon', coordinates: [[lonlat(a), lonlat(L.latLng(a.lat, b.lng)), lonlat(b), lonlat(L.latLng(b.lat, a.lng))]] };
      }
      if (shape === 'polygon' && pts.length >= 3) geom = { type: 'Polygon', coordinates: [pts.map(lonlat)] };
      if (!geom) return false;
      this.cancelDraw();
      onDone(geom);
      return true;
    };
    const click = (e) => {
      pts.push(e.latlng);
      redraw();
      const needed = { point: 1, circle: 2, rect: 2 }[shape];
      if (needed && pts.length >= needed) finish();
    };
    this.map.on('click', click);
    this.map.getContainer().classList.add('drawing');
    this.draw = { tmp, click };
    redraw();
    return finish;
  }

  cancelDraw() {
    if (!this.draw) return;
    this.map.off('click', this.draw.click);
    this.draw.tmp.remove();
    this.map.getContainer().classList.remove('drawing');
    this.draw = null;
  }
}
