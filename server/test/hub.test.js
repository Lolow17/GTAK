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

const objective = (id, lon, lat, props = {}) => ({ t: 'obj.put', obj: { id, kind: 'objective', geom: { type: 'Point', coordinates: [lon, lat] }, props } });

test('objectif mobile : chaque déplacement allonge sa trace', () => {
  joinAll();
  alpha.send(objective('o1', 2.0, 48.0));
  assert.deepEqual(chef.conn.last('obj').obj.track, []);
  clock += 10_000;
  alpha.send(objective('o1', 2.001, 48.0));
  const track = chef.conn.last('obj').obj.track;
  assert.equal(track.length, 1);
  assert.deepEqual(track[0].c, [2.0, 48.0]);
  assert.equal(track[0].ts, 1_000_000);
  // Simple modification du nom : pas de nouveau point de trace.
  alpha.send(objective('o1', 2.001, 48.0, { label: 'Suspect' }));
  assert.equal(chef.conn.last('obj').obj.track.length, 1);
  // Persisté et renvoyé aux retardataires.
  assert.equal(store.getObject('o1').track.length, 1);
});

test('trace limitée aux 30 dernières positions', () => {
  joinAll();
  for (let i = 0; i < 40; i++) {
    clock += 1000;
    alpha.send(objective('o1', 2 + i * 0.001, 48));
  }
  assert.equal(store.getObject('o1').track.length, 30);
});

test('accusé REÇU : diffusé, joint à l\'objectif, remis à zéro si l\'objectif bouge', () => {
  joinAll();
  chef.send(objective('o1', 2, 48));
  alpha.send({ t: 'ack', id: 'o1' });
  const ack = chef.conn.last('ack');
  assert.equal(ack.id, 'o1');
  assert.equal(ack.callsign, 'ALPHA 1');
  bravo.send({ t: 'ack', id: 'o1' });
  const late = connect('ECHO', 'membre');
  late.send({ t: 'join', missionId: mission.id });
  assert.deepEqual(late.conn.last('snapshot').objects[0].acks.map((a) => a.callsign).sort(), ['ALPHA 1', 'BRAVO 1']);
  chef.send(objective('o1', 2.01, 48));
  assert.deepEqual(alpha.conn.last('obj').obj.acks, []);
});

test('accusé refusé pour un objet qui n\'est pas un objectif', () => {
  joinAll();
  chef.send({ t: 'obj.put', obj: { id: 'z', kind: 'zone', geom: { type: 'Circle', center: [2, 48], radius: 10 } } });
  alpha.send({ t: 'ack', id: 'z' });
  assert.equal(alpha.conn.last('error').code, 'bad_object');
});

test('traces des membres : envoyées dans le snapshot, purgées après 10 min', () => {
  joinAll();
  for (let i = 0; i < 5; i++) {
    clock += 2000;
    alpha.send({ t: 'pos', lat: 48 + i * 0.0001, lon: 2 });
  }
  const late = connect('ECHO', 'membre');
  late.send({ t: 'join', missionId: mission.id });
  const trail = late.conn.last('snapshot').trails[alpha.user.id];
  assert.equal(trail.length, 5);
  assert.deepEqual(trail[0], [48, 2, 1_002_000]);
  clock += 11 * 60_000;
  alpha.send({ t: 'pos', lat: 48.1, lon: 2 });
  late.send({ t: 'join', missionId: mission.id });
  assert.equal(late.conn.last('snapshot').trails[alpha.user.id].length, 1);
});
