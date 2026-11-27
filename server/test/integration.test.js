import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import WebSocket from 'ws';
import { createGtakServer } from '../src/index.js';
import { ROOT_DIR } from '../src/config.js';

let gtak, base, dataDir;

before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gtak-test-'));
  gtak = createGtakServer({ rootDir: ROOT_DIR, dataDir, teamCode: '111111', chefCode: '999999', tls: null, dbFile: ':memory:' });
  const addr = await gtak.listen(0, '127.0.0.1');
  base = `http://127.0.0.1:${addr.port}`;
});

after(async () => {
  await gtak.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

async function login(callsign, code) {
  const r = await fetch(`${base}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ callsign, code }) });
  return { status: r.status, body: await r.json(), cookie: r.headers.get('set-cookie') };
}

function openWs(token) {
  const ws = new WebSocket(base.replace('http', 'ws') + '/ws', { headers: { Authorization: `Bearer ${token}` } });
  const inbox = [];
  const waiters = [];
  ws.on('message', (d) => {
    const m = JSON.parse(d.toString());
    inbox.push(m);
    for (const w of [...waiters]) if (w.pred(m)) { waiters.splice(waiters.indexOf(w), 1); w.resolve(m); }
  });
  const next = (t, pred = () => true) =>
    new Promise((resolve, reject) => {
      const found = inbox.find((m) => m.t === t && pred(m));
      if (found) { inbox.splice(inbox.indexOf(found), 1); return resolve(found); }
      const timer = setTimeout(() => reject(new Error(`timeout ${t}`)), 2000);
      waiters.push({ pred: (m) => m.t === t && pred(m), resolve: (m) => { clearTimeout(timer); inbox.splice(inbox.indexOf(m), 1); resolve(m); } });
    });
  return { ws, next, send: (m) => ws.send(JSON.stringify(m)), opened: new Promise((r, j) => { ws.once('open', r); ws.once('error', j); }) };
}

test('connexion : mauvais code refusé, rôles chef/membre', async () => {
  assert.equal((await login('X1', '000000')).status, 401);
  const chef = await login('chef', '999999');
  assert.equal(chef.status, 200);
  assert.equal(chef.body.user.role, 'chef');
  assert.equal(chef.body.user.callsign, 'CHEF');
  assert.match(chef.cookie, /HttpOnly/);
  assert.equal((await login('alpha', '111111')).body.user.role, 'membre');
});

test('API protégée sans jeton', async () => {
  assert.equal((await fetch(`${base}/api/missions`)).status, 401);
  const ws = new WebSocket(base.replace('http', 'ws') + '/ws');
  await assert.rejects(new Promise((r, j) => { ws.once('open', r); ws.once('error', j); }));
});

test('scénario complet : mission, positions, objectif, fichier', async () => {
  const chef = (await login('CHEF', '999999')).body.token;
  const alpha = (await login('ALPHA 1', '111111')).body.token;
  const auth = (t) => ({ Authorization: `Bearer ${t}`, 'Content-Type': 'application/json' });

  // Un membre ne peut pas créer de mission.
  assert.equal((await fetch(`${base}/api/missions`, { method: 'POST', headers: auth(alpha), body: JSON.stringify({ name: 'X' }) })).status, 403);
  const created = await fetch(`${base}/api/missions`, { method: 'POST', headers: auth(chef), body: JSON.stringify({ name: 'Domiciliaire test', brief: { adresse: '1 rue Fictive' } }) });
  assert.equal(created.status, 201);
  const { mission } = await created.json();
  assert.equal(mission.brief.adresse, '1 rue Fictive');

  const c = openWs(chef);
  const a = openWs(alpha);
  await Promise.all([c.opened, a.opened]);
  await c.next('welcome');
  await a.next('welcome');
  c.send({ t: 'join', missionId: mission.id });
  await c.next('snapshot');
  a.send({ t: 'join', missionId: mission.id });
  await a.next('snapshot');

  a.send({ t: 'pos', lat: 45.75, lon: 4.85, acc: 6 });
  const pos = await c.next('pos');
  assert.equal(pos.lat, 45.75);

  c.send({ t: 'obj.put', obj: { kind: 'objective', geom: { type: 'Point', coordinates: [4.851, 45.751] } } });
  const obj = await a.next('obj');
  assert.equal(obj.obj.kind, 'objective');
  assert.equal(obj.by, 'CHEF');

  // Envoi d'un plan (PNG) puis lecture.
  const png = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8cfc0f01f0005000201a5f2e1d10000000049454e44ae426082', 'hex');
  const up = await fetch(`${base}/api/missions/${mission.id}/files?name=plan.png`, { method: 'POST', headers: { Authorization: `Bearer ${alpha}`, 'Content-Type': 'image/png' }, body: png });
  assert.equal(up.status, 201);
  const { file } = await up.json();
  assert.equal((await c.next('file')).file.id, file.id);
  const dl = await fetch(`${base}/api/files/${file.id}`, { headers: { Authorization: `Bearer ${chef}` } });
  assert.equal(dl.headers.get('content-type'), 'image/png');
  assert.deepEqual(Buffer.from(await dl.arrayBuffer()), png);

  const bad = await fetch(`${base}/api/missions/${mission.id}/files`, { method: 'POST', headers: { Authorization: `Bearer ${alpha}`, 'Content-Type': 'text/html' }, body: '<script>' });
  assert.equal(bad.status, 415);

  // Mise à jour du dossier : diffusée en direct.
  const patch = await fetch(`${base}/api/missions/${mission.id}`, { method: 'PATCH', headers: auth(chef), body: JSON.stringify({ brief: { adresse: '2 rue Fictive', dangers: 'Chien' } }) });
  assert.equal(patch.status, 200);
  assert.equal((await a.next('mission')).mission.brief.dangers, 'Chien');

  c.ws.close();
  a.ws.close();
});

test('fichiers statiques : application, Leaflet, pas de sortie du dossier', async () => {
  const index = await fetch(`${base}/`);
  assert.equal(index.status, 200);
  assert.match(index.headers.get('content-security-policy'), /default-src 'self'/);
  assert.equal((await fetch(`${base}/vendor/leaflet/leaflet.css`)).status, 200);
  assert.equal((await fetch(`${base}/..%2f..%2fpackage.json`)).status, 404);
  assert.equal((await fetch(`${base}/vendor/leaflet/..%2f..%2f..%2fpackage.json`)).status, 404);
});
