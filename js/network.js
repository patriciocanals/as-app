// Red de vuelos: vuelos directos y con escala (hasta 1 escala). Funciones puras, sin DOM.
//
// Una escala es un tramo A→C seguido de C→B. C solo es un punto de enlace: no cuenta como destino del viaje.
// Se reutiliza flightsOn() (horarios reales por día de la semana) y availability() (asientos libres).
import { flightsOn, availability, addDays, isConfigured } from './schedule.js';
import { DAY } from './calc.js';

/** Margen mínimo (min) entre la llegada del primer tramo y la salida del segundo. */
export const MIN_LAYOVER = 30;
export const CLS_ORDER = ['F', 'B', 'W', 'Y'];

/** Índice de vuelos por fecha y aeropuerto de origen (se calcula una vez por fecha y se reutiliza). */
export function makeIndex(state) {
  const pairs = new Set();
  for (const r of state.routes) {
    if (!isConfigured(r.aircraft?.config)) continue;
    pairs.add(`${r.origin}>${r.dest}`);
    pairs.add(`${r.dest}>${r.origin}`);
  }
  const cache = new Map();
  /** Map(origen -> vuelos que salen ese día), cada vuelo ya trae destino, horas y precios. */
  const on = (iso) => {
    if (!cache.has(iso)) {
      const byOrigin = new Map();
      for (const p of pairs) {
        const [o, d] = p.split('>');
        const fl = flightsOn(state, o, d, iso);
        if (fl.length) byOrigin.set(o, [...(byOrigin.get(o) || []), ...fl]);
      }
      cache.set(iso, byOrigin);
    }
    return cache.get(iso);
  };
  return { on, pairs };
}

/** Primera fecha (desde `from`, hasta `days` días) en la que sale algún vuelo de `origin`. */
export function firstDateFrom(state, origin, from, { days = 28, index = makeIndex(state) } = {}) {
  for (let i = 0; i < days; i++) {
    const d = addDays(from, i);
    if ((index.on(d).get(origin) || []).length) return d;
  }
  return null;
}

function buildTrip(state, legs, pax) {
  const first = legs[0];
  const last = legs[legs.length - 1];
  // minutos desde la salida (00:00 del día del primer tramo) hasta la llegada final
  const arrAbs = legs.length > 1 ? first.arrDayOffset * DAY + last.depMin + last.duration : first.depMin + first.duration;
  const prices = {};
  const free = {};
  for (const c of CLS_ORDER) {
    const ps = legs.map((f) => f.prices[c] || 0);
    prices[c] = ps.every((p) => p > 0) ? ps.reduce((a, b) => a + b, 0) : 0;
    free[c] = Math.min(...legs.map((f) => availability(state, f, c)));
  }
  const priced = CLS_ORDER.filter((c) => prices[c] > 0);
  const buyable = priced.filter((c) => free[c] >= pax);
  return {
    legs, stops: legs.length - 1, via: legs.length > 1 ? first.dest : null, date: first.date,
    depMin: first.depMin, arrMin: arrAbs % DAY, arrDayOffset: Math.floor(arrAbs / DAY), duration: arrAbs - first.depMin,
    layover: legs.length > 1 ? last.depMin - first.arrMin : 0,
    prices, free,
    from: priced.length ? Math.min(...(buyable.length ? buyable : priced).map((c) => prices[c])) : 0,
    available: buyable.length > 0,
  };
}

/** Vuelos de `origin` a `dest` en la fecha: directos primero y después los de 1 escala; cada grupo por hora de salida. */
export function findTrips(state, origin, dest, iso, { maxStops = 1, pax = 1, index = makeIndex(state) } = {}) {
  if (origin === dest) return [];
  const trips = [];
  for (const f1 of index.on(iso).get(origin) || []) {
    if (f1.dest === dest) { trips.push(buildTrip(state, [f1], pax)); continue; }
    if (maxStops < 1 || f1.dest === origin) continue;
    for (const f2 of index.on(addDays(iso, f1.arrDayOffset)).get(f1.dest) || []) {
      if (f2.dest === dest && f2.depMin >= f1.arrMin + MIN_LAYOVER) trips.push(buildTrip(state, [f1, f2], pax));
    }
  }
  return trips.sort((a, b) => a.stops - b.stops || a.depMin - b.depMin || a.duration - b.duration);
}

/**
 * Todos los destinos alcanzables desde `origin` ese día, con su mejor opción directa y su mejor opción con escala.
 * @returns {{code:string, direct:object|null, stop:object|null, directCount:number, stopCount:number, from:number, available:boolean}[]}
 *          ordenado por precio (los completos al final)
 */
export function exploreFrom(state, origin, iso, { maxStops = 1, pax = 1, index = makeIndex(state) } = {}) {
  const dests = new Map();
  const note = (code, trip, key) => {
    const e = dests.get(code) || { code, direct: null, stop: null, directCount: 0, stopCount: 0 };
    e[`${key}Count`]++;
    const best = e[key];
    const better = !best || (trip.available && !best.available) || (trip.available === best.available && trip.from > 0 && (best.from === 0 || trip.from < best.from));
    if (better) e[key] = trip;
    dests.set(code, e);
  };
  for (const f1 of index.on(iso).get(origin) || []) {
    note(f1.dest, buildTrip(state, [f1], pax), 'direct');
    if (maxStops < 1) continue;
    for (const f2 of index.on(addDays(iso, f1.arrDayOffset)).get(f1.dest) || []) {
      if (f2.dest === origin || f2.dest === f1.dest || f2.depMin < f1.arrMin + MIN_LAYOVER) continue;
      note(f2.dest, buildTrip(state, [f1, f2], pax), 'stop');
    }
  }
  const price = (e) => [e.direct, e.stop].filter((t) => t && t.from > 0 && t.available).map((t) => t.from);
  return [...dests.values()].map((e) => {
    const ps = price(e);
    const any = [e.direct, e.stop].filter(Boolean).flatMap((t) => (t.from > 0 ? [t.from] : []));
    return { ...e, available: ps.length > 0, from: ps.length ? Math.min(...ps) : any.length ? Math.min(...any) : 0 };
  }).sort((a, b) => Number(b.available) - Number(a.available) || (a.from || Infinity) - (b.from || Infinity) || a.code.localeCompare(b.code));
}
