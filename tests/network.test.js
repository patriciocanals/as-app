import test from 'node:test';
import assert from 'node:assert/strict';
import { findTrips, exploreFrom, firstDateFrom, MIN_LAYOVER } from '../js/network.js';
import { parseCoords, coordsOf, nearLng, arc } from '../js/geo.js';

const cfg = [{ cls: 'B', count: 4, layout: '2-2' }, { cls: 'Y', count: 20, layout: '3-3' }];
const ALL = [0, 1, 2, 3, 4, 5, 6];
let n = 100;
const route = (id, origin, dest, t1, t2, deps, y = 100, days = ALL) => ({
  id, origin, dest, t1, t2, r1: 60, aircraftCount: 1, aircraft: { model: 'a320-200', name: 'A320', config: cfg },
  prices: { Y: y, W: 0, B: y * 3, F: 0 },
  rotations: deps.map((h) => { const r = { id: `${id}-${n}`, outNo: n, retNo: n + 1, outDep: h, days }; n += 2; return r; }),
});
const base = (routes, bookings = []) => ({ airline: { code: 'AW' }, routes, bookings });
const DAY = '2027-01-04'; // lunes

test('directo: un vuelo A→B sin escalas', () => {
  const s = base([route('r1', 'MAD', 'LHR', 140, 150, ['08:00'])]);
  const t = findTrips(s, 'MAD', 'LHR', DAY);
  assert.equal(t.length, 1);
  assert.deepEqual([t[0].stops, t[0].via, t[0].duration, t[0].from], [0, null, 140, 100]);
});

test('escala: A→C y C→B; el segundo vuelo debe salir después de llegar el primero', () => {
  const s = base([route('r1', 'MAD', 'LHR', 140, 150, ['08:00']), route('r2', 'LHR', 'JFK', 480, 430, ['09:00', '12:00'], 300)]);
  const t = findTrips(s, 'MAD', 'JFK', DAY);
  assert.equal(t.length, 1, 'el LHR→JFK de las 09:00 sale antes de que llegue el MAD→LHR (10:20)');
  assert.deepEqual([t[0].stops, t[0].via, t[0].layover], [1, 'LHR', 12 * 60 - (8 * 60 + 140)]);
  assert.equal(t[0].duration, (12 * 60 + 480) - 8 * 60);
  assert.equal(t[0].from, 400); // 100 + 300
  assert.equal(t[0].legs.length, 2);
});

test('el margen mínimo de escala se respeta', () => {
  const dep2 = `${String(Math.floor((8 * 60 + 140 + MIN_LAYOVER - 1) / 60)).padStart(2, '0')}:${String((8 * 60 + 140 + MIN_LAYOVER - 1) % 60).padStart(2, '0')}`;
  const s = base([route('r1', 'MAD', 'LHR', 140, 150, ['08:00']), route('r2', 'LHR', 'JFK', 480, 430, [dep2])]);
  assert.equal(findTrips(s, 'MAD', 'JFK', DAY).length, 0);
});

test('maxStops 0: solo directos; los directos van antes que los de escala', () => {
  const s = base([route('r1', 'MAD', 'LHR', 140, 150, ['07:00']), route('r2', 'LHR', 'JFK', 480, 430, ['12:00'], 300), route('r3', 'MAD', 'JFK', 500, 450, ['20:00'], 900)]);
  assert.deepEqual(findTrips(s, 'MAD', 'JFK', DAY, { maxStops: 0 }).map((t) => t.stops), [0]);
  assert.deepEqual(findTrips(s, 'MAD', 'JFK', DAY).map((t) => t.stops), [0, 1]);
});

test('la escala funciona en sentido inverso (las rutas se venden en ambos sentidos)', () => {
  const s = base([route('r1', 'MAD', 'LHR', 140, 150, ['08:00']), route('r2', 'LHR', 'JFK', 480, 430, ['12:00'])]);
  const t = findTrips(s, 'JFK', 'MAD', DAY);
  assert.equal(t.length, 1);
  assert.ok(t.every((x) => x.stops === 1 && x.via === 'LHR'));
});

test('llegada al día siguiente: el segundo tramo se busca en la fecha de llegada', () => {
  const s = base([route('r1', 'MAD', 'JFK', 1500, 1500, ['20:00']), route('r2', 'JFK', 'MIA', 180, 180, ['09:00', '23:00'])]);
  const t = findTrips(s, 'MAD', 'MIA', DAY);
  // el MAD→JFK de las 20:00 dura 25 h y llega a las 21:00 del día siguiente: solo encaja el JFK→MIA de las 23:00 de ese día
  assert.equal(t.length, 1);
  assert.equal(t[0].legs[1].date, '2027-01-05');
  assert.equal(t[0].legs[1].depMin, 23 * 60);
  assert.deepEqual([t[0].arrDayOffset, t[0].arrMin], [2, 120]);
});

test('precio y asientos: no hay opción reservable si faltan asientos en algún tramo', () => {
  const s = base([route('r1', 'MAD', 'LHR', 140, 150, ['08:00']), route('r2', 'LHR', 'JFK', 480, 430, ['12:00'])]);
  assert.equal(findTrips(s, 'MAD', 'JFK', DAY, { pax: 2 })[0].available, true);
  assert.equal(findTrips(s, 'MAD', 'JFK', DAY, { pax: 50 })[0].available, false);
});

test('explorar: C solo-escala aparece como destino únicamente por sus propios vuelos', () => {
  const s = base([route('r1', 'MAD', 'LHR', 140, 150, ['08:00']), route('r2', 'LHR', 'SYD', 1300, 1300, ['12:00'], 800)]);
  const e = exploreFrom(s, 'MAD', DAY);
  const by = Object.fromEntries(e.map((x) => [x.code, x]));
  assert.ok(by.LHR.direct && !by.LHR.stop);
  assert.ok(!by.SYD.direct && by.SYD.stop && by.SYD.stop.via === 'LHR');
  assert.ok(!by.MAD, 'el origen no es destino de sí mismo');
  assert.deepEqual(exploreFrom(s, 'MAD', DAY, { maxStops: 0 }).map((x) => x.code), ['LHR']);
});

test('explorar: un destino con directo y con escala junta ambas opciones y muestra el precio menor', () => {
  const s = base([route('r1', 'MAD', 'LHR', 140, 150, ['07:00']), route('r2', 'LHR', 'JFK', 480, 430, ['12:00'], 100), route('r3', 'MAD', 'JFK', 500, 450, ['20:00'], 900)]);
  const jfk = exploreFrom(s, 'MAD', DAY).find((x) => x.code === 'JFK');
  assert.ok(jfk.direct && jfk.stop);
  assert.equal(jfk.from, 200); // 100 + 100 con escala < 900 directo
});

test('firstDateFrom encuentra el siguiente día con vuelos', () => {
  const s = base([route('r1', 'MAD', 'LHR', 140, 150, ['08:00'], 100, [2])]); // solo miércoles
  assert.equal(firstDateFrom(s, 'MAD', DAY), '2027-01-06');
  assert.equal(firstDateFrom(s, 'XXX', DAY), null);
});

test('geo: parseCoords, prioridad del lat/lng propio y camino corto por el Pacífico', () => {
  const t = parseCoords('MAD:40.47,-3.56\nSYD:-33.95,151.18\nbasura\nLAX:33.94,-118.41');
  assert.deepEqual(t.get('MAD'), [40.47, -3.56]);
  assert.equal(t.size, 3);
  assert.deepEqual(coordsOf('MAD', { MAD: { lat: 1, lng: 2 } }, t), [1, 2]);
  assert.deepEqual(coordsOf('MAD', {}, t), [40.47, -3.56]);
  assert.equal(coordsOf('ZZZ', {}, t), null);
  assert.equal(nearLng(151.18, -118.41), -208.82);
  const a = arc([33.94, -118.41], [-33.95, nearLng(151.18, -118.41)]);
  assert.deepEqual([a[0], a.at(-1)], [[33.94, -118.41], [-33.95, -208.82]]);
});
