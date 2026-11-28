import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseClientMessage, validateBrief, ProtocolError } from '../src/protocol.js';

const parse = (o) => parseClientMessage(JSON.stringify(o));
const rejects = (o, code) => assert.throws(() => parse(o), (e) => e instanceof ProtocolError && (!code || e.code === code));

test('rejette le JSON invalide et les types inconnus', () => {
  assert.throws(() => parseClientMessage('{oops'), { code: 'bad_json' });
  rejects({ t: 'hack' }, 'unknown_type');
  rejects([1, 2], 'bad_message');
});

test('position : bornes lat/lon', () => {
  assert.deepEqual(parse({ t: 'pos', lat: 48.85, lon: 2.35, acc: 5 }), { t: 'pos', lat: 48.85, lon: 2.35, acc: 5, hdg: undefined, spd: undefined });
  rejects({ t: 'pos', lat: 91, lon: 2 });
  rejects({ t: 'pos', lat: '48', lon: 2 });
  rejects({ t: 'pos', lat: 48, lon: 2, hdg: 400 });
});

test('objectif = point, zone = cercle ou polygone', () => {
  const obj = parse({ t: 'obj.put', obj: { kind: 'objective', geom: { type: 'Point', coordinates: [2.35, 48.85] } } }).obj;
  assert.equal(obj.kind, 'objective');
  rejects({ t: 'obj.put', obj: { kind: 'objective', geom: { type: 'Circle', center: [2, 48], radius: 10 } } }, 'bad_geometry');
  const zone = parse({ t: 'obj.put', obj: { kind: 'zone', geom: { type: 'Circle', center: [2, 48], radius: 50.4 }, props: { role: 'exclusion' } } }).obj;
  assert.equal(zone.geom.radius, 50);
  assert.equal(zone.props.role, 'exclusion');
  rejects({ t: 'obj.put', obj: { kind: 'zone', geom: { type: 'Polygon', coordinates: [[[2, 48], [2.1, 48]]] } } }, 'bad_geometry');
  rejects({ t: 'obj.put', obj: { kind: 'zone', geom: { type: 'Circle', center: [2, 48], radius: 10 }, props: { role: 'pirate' } } });
});

test('props : champs inconnus supprimés, longueurs limitées', () => {
  const o = parse({ t: 'obj.put', obj: { kind: 'marker', geom: { type: 'Point', coordinates: [2, 48] }, props: { label: ' Porte ', icon: 'acces', evil: '<script>' } } }).obj;
  assert.deepEqual(o.props, { label: 'Porte', icon: 'acces' });
  rejects({ t: 'obj.put', obj: { kind: 'marker', geom: { type: 'Point', coordinates: [2, 48] }, props: { label: 'x'.repeat(81) } } });
});

test('chat, statut, alerte', () => {
  assert.equal(parse({ t: 'chat', text: '  En place  ' }).text, 'En place');
  rejects({ t: 'chat', text: '   ' });
  assert.equal(parse({ t: 'status', code: 'en_place' }).code, 'en_place');
  rejects({ t: 'status', code: 'dodo' });
  assert.equal(parse({ t: 'alert', on: true }).on, true);
  rejects({ t: 'alert', on: 'yes' });
});

test('dossier : ne garde que les champs connus', () => {
  assert.deepEqual(validateBrief({ adresse: '1 rue X', autre: 'y' }), { adresse: '1 rue X' });
});

test('objectif : type par défaut principal, types connus seulement', () => {
  const o = parse({ t: 'obj.put', obj: { kind: 'objective', geom: { type: 'Point', coordinates: [2, 48] } } }).obj;
  assert.equal(o.props.type, 'principal');
  assert.equal(parse({ t: 'obj.put', obj: { kind: 'objective', geom: { type: 'Point', coordinates: [2, 48] }, props: { type: 'vehicule' } } }).obj.props.type, 'vehicule');
  rejects({ t: 'obj.put', obj: { kind: 'objective', geom: { type: 'Point', coordinates: [2, 48] }, props: { type: 'ovni' } } });
});

test('le client ne peut pas imposer la trace d\'un objectif', () => {
  const o = parse({ t: 'obj.put', obj: { kind: 'objective', geom: { type: 'Point', coordinates: [2, 48] }, track: [{ c: [0, 0], ts: 1 }] } }).obj;
  assert.equal(o.track, undefined);
});

test('accusé de réception', () => {
  assert.deepEqual(parse({ t: 'ack', id: 'obj-1' }), { t: 'ack', id: 'obj-1' });
  rejects({ t: 'ack', id: '../x' });
});
