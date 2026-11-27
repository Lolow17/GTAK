// Simulateur d'équipe : des coéquipiers virtuels qui se déplacent autour d'un point.
// Usage : npm run simulate --  --url http://localhost:8080 --code 123456 [--n 4] [--lat 45.76 --lon 4.84] [--mission <id>]
import WebSocket from 'ws';

const args = Object.fromEntries(process.argv.slice(2).reduce((acc, a, i, arr) => (a.startsWith('--') ? [...acc, [a.slice(2), arr[i + 1]]] : acc), []));
const url = args.url || 'http://localhost:8080';
const code = args.code;
const n = Number(args.n || 4);
const center = [Number(args.lat || 45.764), Number(args.lon || 4.8357)];
if (!code) {
  console.error('Indiquez le code équipe : --code 123456');
  process.exit(1);
}

const NAMES = ['ALPHA 1', 'ALPHA 2', 'BRAVO 1', 'BRAVO 2', 'CHARLIE 1', 'CHARLIE 2', 'DELTA 1', 'DELTA 2'];
const STATUSES = ['en_route', 'en_place', 'engage', 'ras'];

async function post(path, body, token) {
  const r = await fetch(url + path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) }, body: JSON.stringify(body) });
  const data = await r.json();
  if (!r.ok) throw new Error(data.error);
  return data;
}

async function missionId(token) {
  if (args.mission) return args.mission;
  const r = await fetch(url + '/api/missions', { headers: { Authorization: `Bearer ${token}` } });
  const { missions } = await r.json();
  const m = missions.find((x) => x.status === 'active');
  if (!m) throw new Error("Aucune mission active : créez-en une dans l'application (compte chef).");
  return m.id;
}

for (let i = 0; i < n; i++) {
  const callsign = `SIM ${NAMES[i % NAMES.length]}`;
  const { token } = await post('/api/login', { callsign, code });
  const mid = await missionId(token);
  const ws = new WebSocket(url.replace(/^http/, 'ws') + '/ws', { headers: { Authorization: `Bearer ${token}` } });
  const radius = 60 + i * 35; // mètres
  let angle = (i / n) * 2 * Math.PI;
  ws.on('open', () => {
    ws.send(JSON.stringify({ t: 'join', missionId: mid }));
    ws.send(JSON.stringify({ t: 'status', code: STATUSES[i % STATUSES.length] }));
    console.log(`${callsign} connecté`);
    setInterval(() => {
      angle += 0.08;
      const lat = center[0] + (radius * Math.cos(angle)) / 111_320;
      const lon = center[1] + (radius * Math.sin(angle)) / (111_320 * Math.cos((center[0] * Math.PI) / 180));
      const hdg = ((angle * 180) / Math.PI + 90) % 360;
      ws.send(JSON.stringify({ t: 'pos', lat, lon, acc: 5, hdg, spd: 1.4 }));
    }, 2000);
  });
  ws.on('message', (d) => {
    const m = JSON.parse(d);
    if (m.t === 'error') console.log(`${callsign} erreur :`, m.message);
    if (m.t === 'chat' && !m.msg.callsign.startsWith('SIM')) console.log(`[chat] ${m.msg.callsign} : ${m.msg.text}`);
  });
  ws.on('close', () => console.log(`${callsign} déconnecté`));
}
