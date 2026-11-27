import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/store.js';
import { Hub } from '../src/hub.js';

let store, hub, clock, mission, chef, alpha, bravo;

function fakeConn() {
  const c = { inbox: [], send: (m) => c.inbox.push(m), close() {} };
  c.last = (t) => [...c.inbox].reverse().find((m) => m.t === t);
  c.all = (t) => c.inbox.filter((m) => m.t === t);
  return c;
}

function connect(callsign, role) {
  const user = store.upsertUser(callsign, role);
  const conn = fakeConn();
  hub.attach(conn, user);
  return { user, conn, send: (m) => hub.receive(conn, JSON.stringify(m)) };
}

beforeEach(() => {
  clock = 1_000_000;
  store = new Store(':memory:', { now: () => clock });
  hub = new Hub(store, { now: () => clock });
  chef = connect('CHEF', 'chef');
  alpha = connect('ALPHA 1', 'membre');
  bravo = connect('BRAVO 1', 'membre');
  mission = store.createMission({ name: 'Exercice', createdBy: chef.user.id });
});

const joinAll = () => [chef, alpha, bravo].forEach((c) => c.send({ t: 'join', missionId: mission.id }));

test('welcome puis snapshot au join', () => {
  assert.equal(alpha.conn.inbox[0].t, 'welcome');
  alpha.send({ t: 'join', missionId: mission.id });
  const snap = alpha.conn.last('snapshot');
  assert.equal(snap.mission.id, mission.id);
  assert.deepEqual(snap.objects, []);
});

test('refuse les actions hors mission', () => {
  alpha.send({ t: 'pos', lat: 48, lon: 2 });
  assert.equal(alpha.conn.last('error').code, 'no_mission');
});

test('les positions sont relayées aux autres membres de la mission seulement', () => {
  const other = store.createMission({ name: 'Autre' });
  chef.send({ t: 'join', missionId: mission.id });
  alpha.send({ t: 'join', missionId: mission.id });
  bravo.send({ t: 'join', missionId: other.id });
  alpha.send({ t: 'pos', lat: 48.85, lon: 2.35 });
  const p = chef.conn.last('pos');
  assert.equal(p.uid, alpha.user.id);
  assert.equal(p.lat, 48.85);
  assert.equal(alpha.conn.last('pos'), undefined, "l'émetteur ne reçoit pas sa propre position");
  assert.equal(bravo.conn.last('pos'), undefined, 'autre mission : rien reçu');
});

test('objectif désigné : diffusé à tous et persistant', () => {
  joinAll();
  alpha.send({ t: 'obj.put', obj: { id: 'obj-1', kind: 'objective', geom: { type: 'Point', coordinates: [2.35, 48.85] }, props: { label: 'Cible' } } });
  for (const c of [chef, alpha, bravo]) assert.equal(c.conn.last('obj').obj.id, 'obj-1');
  assert.equal(chef.conn.last('obj').created, true);
  assert.equal(store.listObjects(mission.id).length, 1);
  // Un nouvel arrivant le voit dans le snapshot.
  const late = connect('CHARLIE', 'membre');
  late.send({ t: 'join', missionId: mission.id });
  assert.equal(late.conn.last('snapshot').objects[0].props.label, 'Cible');
});

test('suppression : créateur ou chef uniquement', () => {
  joinAll();
  alpha.send({ t: 'obj.put', obj: { id: 'z1', kind: 'zone', geom: { type: 'Circle', center: [2, 48], radius: 30 } } });
  bravo.send({ t: 'obj.del', id: 'z1' });
  assert.equal(bravo.conn.last('error').code, 'forbidden');
  chef.send({ t: 'obj.del', id: 'z1' });
  assert.equal(bravo.conn.last('obj.del').id, 'z1');
  assert.equal(store.getObject('z1'), undefined);
});

test('un objet ne peut pas changer de mission ni de type', () => {
  joinAll();
  alpha.send({ t: 'obj.put', obj: { id: 'p1', kind: 'post', geom: { type: 'Point', coordinates: [2, 48] } } });
  alpha.send({ t: 'obj.put', obj: { id: 'p1', kind: 'objective', geom: { type: 'Point', coordinates: [2, 48] } } });
  assert.equal(alpha.conn.last('error').code, 'bad_object');
  const other = store.createMission({ name: 'Autre' });
  bravo.send({ t: 'join', missionId: other.id });
  bravo.send({ t: 'obj.put', obj: { id: 'p1', kind: 'post', geom: { type: 'Point', coordinates: [3, 49] } } });
  assert.equal(bravo.conn.last('error').code, 'forbidden');
});

test('chat et statut', () => {
  joinAll();
  alpha.send({ t: 'chat', text: 'En place côté nord' });
  assert.equal(bravo.conn.last('chat').msg.callsign, 'ALPHA 1');
  assert.equal(alpha.conn.last('chat').msg.text, 'En place côté nord', "l'émetteur reçoit l'écho");
  alpha.send({ t: 'status', code: 'en_place' });
  assert.equal(chef.conn.last('member').member.status.code, 'en_place');
});

test('alerte : levée par émetteur ou chef, transmise aux retardataires', () => {
  joinAll();
  alpha.send({ t: 'pos', lat: 48.1, lon: 2.1 });
  alpha.send({ t: 'alert', on: true });
  const a = bravo.conn.last('alert');
  assert.equal(a.on, true);
  assert.equal(a.pos.lat, 48.1);
  bravo.send({ t: 'alert', on: false });
  assert.equal(bravo.conn.last('error').code, 'forbidden');
  const late = connect('DELTA', 'membre');
  late.send({ t: 'join', missionId: mission.id });
  assert.equal(late.conn.last('snapshot').alert.callsign, 'ALPHA 1');
  chef.send({ t: 'alert', on: false });
  assert.equal(alpha.conn.last('alert').on, false);
});

test('déconnexion : le membre passe hors ligne mais garde sa dernière position', () => {
  joinAll();
  bravo.send({ t: 'pos', lat: 48.2, lon: 2.2 });
  hub.detach(bravo.conn);
  const m = chef.conn.last('member').member;
  assert.equal(m.callsign, 'BRAVO 1');
  assert.equal(m.online, false);
  assert.equal(m.pos.lat, 48.2);
});

test('limitation de débit', () => {
  alpha.send({ t: 'join', missionId: mission.id });
  for (let i = 0; i < 60; i++) alpha.send({ t: 'ping' });
  assert.ok(alpha.conn.all('error').some((e) => e.code === 'rate_limited'));
  clock += 5000;
  alpha.send({ t: 'ping' });
  assert.equal(alpha.conn.inbox.at(-1).t, 'pong');
});

test('mission clôturée : plus de join possible', () => {
  joinAll();
  const closed = store.updateMission(mission.id, { status: 'closed' });
  hub.notifyMission(closed);
  assert.equal(alpha.conn.last('mission').mission.status, 'closed');
  alpha.send({ t: 'join', missionId: mission.id });
  assert.equal(alpha.conn.last('error').code, 'closed');
});
