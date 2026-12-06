import * as store from '../store.js';
import { $, $$, esc, airport, flagImg, money, fmtDate, fmtDuration, timeStr, arrDayTag, cabinName } from '../util.js';
import { addDays, todayISO, seatSummary } from '../schedule.js';
import { findTrips, CLS_ORDER as ORDER } from '../network.js';
import { getFlow, setFlow } from '../flow.js';
import { go } from '../nav.js';

function segmentSummary(seg, label) {
  return `<div class="picked">
    <span class="tag">${label}</span>
    <strong>${seg.origin} → ${seg.dest}</strong> · ${esc(seg.number)} · ${fmtDate(seg.date, 'short')} · ${timeStr(seg.depMin)}–${timeStr(seg.arrMin)}
    · ${cabinName(seg.cls)} · ${money(seg.price)} /pax
  </div>`;
}

const cityOf = (c) => airport(c).city;

function fares(t, i, pax) {
  return `<div class="fares">
    ${ORDER.map((c) => {
      const price = t.prices[c];
      const free = t.free[c];
      const off = !price || free < pax;
      return `<button class="fare ${off ? 'off' : ''}" data-i="${i}" data-c="${c}" ${off ? 'disabled' : ''}>
        <span class="fare-name">${cabinName(c)}</span>
        <span class="fare-price">${price ? money(price) : '—'}</span>
        <span class="fare-left">${!price ? 'No disponible' : free < pax ? (free ? `Solo quedan ${free}` : 'Completo') : free <= 9 ? `Quedan ${free}` : 'Disponible'}</span>
      </button>`;
    }).join('')}
  </div>`;
}

function directCard(t, i, pax) {
  const f = t.legs[0];
  return `<article class="flight card">
    <div class="f-main">
      <div class="f-times">
        <div><span class="big">${timeStr(f.depMin)}</span><span class="iata">${f.origin}</span></div>
        <div class="f-line"><span>${fmtDuration(f.duration)}</span><i></i><span>Directo</span></div>
        <div><span class="big">${timeStr(f.arrMin)}${arrDayTag(f.arrDayOffset)}</span><span class="iata">${f.dest}</span></div>
      </div>
      <div class="f-meta">Vuelo <strong>${esc(f.number)}</strong> · ${esc(f.aircraftName)} · <span class="muted">${seatSummary(f.config)}</span></div>
    </div>
    ${fares(t, i, pax)}
  </article>`;
}

/** Viaje con escala: dos tramos A→C y C→B. Se reserva junto y da dos tickets. */
function stopCard(t, i, pax) {
  const [a, b] = t.legs;
  return `<article class="flight card conn">
    <div class="f-main">
      <div class="f-times">
        <div><span class="big">${timeStr(t.depMin)}</span><span class="iata">${a.origin}</span></div>
        <div class="f-line"><span>${fmtDuration(t.duration)}</span><i></i><span>1 escala · ${t.via}</span></div>
        <div><span class="big">${timeStr(t.arrMin)}${arrDayTag(t.arrDayOffset)}</span><span class="iata">${b.dest}</span></div>
      </div>
      <ul class="legs">
        <li><b>${esc(a.number)}</b> ${a.origin} ${timeStr(a.depMin)} → ${a.dest} ${timeStr(a.arrMin)}${arrDayTag(a.arrDayOffset)} <span class="muted">· ${esc(a.aircraftName)}</span></li>
        <li class="layover">Escala en ${esc(cityOf(t.via))} (${t.via}) · ${fmtDuration(t.layover)}</li>
        <li><b>${esc(b.number)}</b> ${b.origin} ${timeStr(b.depMin)} → ${b.dest} ${timeStr(b.arrMin)}${arrDayTag(b.arrDayOffset)} <span class="muted">· ${esc(b.aircraftName)}</span></li>
      </ul>
      <div class="f-meta muted small">Se reserva junto y recibes un ticket por cada tramo.</div>
    </div>
    ${fares(t, i, pax)}
  </article>`;
}

const segOf = (f, cls) => ({
  key: f.key, number: f.number, origin: f.origin, dest: f.dest, date: f.date,
  depMin: f.depMin, arrMin: f.arrMin, arrDayOffset: f.arrDayOffset, duration: f.duration,
  aircraftId: f.aircraftId, aircraftName: f.aircraftName, config: f.config, cls, price: f.prices[cls],
});

export function render(root) {
  const state = store.get();
  const flow = getFlow();
  if (!flow.o) { go('/'); return; }
  const rt = flow.trip === 'rt';
  const stage = !flow.out ? 'out' : rt && !flow.back ? 'back' : 'done';

  if (stage === 'done') { go('/book'); return; }

  const [o, d, date] = stage === 'out' ? [flow.o, flow.d, flow.dep] : [flow.d, flow.o, flow.ret];
  const minDate = stage === 'out' ? todayISO() : flow.dep;
  const pax = flow.pax || 1;
  const trips = findTrips(state, o, d, date, { pax });
  const nDirect = trips.filter((t) => !t.stops).length;
  const heading = (txt) => `<h2 class="f-group">${txt}</h2>`;

  root.innerHTML = `
  <section class="section narrow">
    <div class="steps"><span class="${stage === 'out' ? 'on' : 'done'}">1 · Ida</span>${rt ? `<span class="${stage === 'back' ? 'on' : ''}">2 · Vuelta</span>` : ''}<span>${rt ? 3 : 2} · Pasajeros y asientos</span><span>${rt ? 4 : 3} · Confirmación</span></div>
    <h1>${stage === 'out' ? 'Elige tu vuelo de ida' : 'Elige tu vuelo de vuelta'}</h1>
    <p class="route-line">${flagImg(airport(o).cc)} <strong>${esc(airport(o).city)} (${o})</strong> → ${flagImg(airport(d).cc)} <strong>${esc(airport(d).city)} (${d})</strong> · ${pax} pasajero${pax > 1 ? 's' : ''}</p>
    ${flow.out ? segmentSummary(flow.out, 'Ida') : ''}${flow.outVia ? segmentSummary(flow.outVia, 'Ida · tramo 2') : ''}

    <div class="datebar">
      <button class="btn btn-outline" id="prev" ${addDays(date, -1) < minDate ? 'disabled' : ''}>‹ Día anterior</button>
      <strong>${fmtDate(date)}</strong>
      <button class="btn btn-outline" id="next">Día siguiente ›</button>
    </div>

    ${trips.length ? `${nDirect && nDirect < trips.length ? heading('Vuelos directos') : ''}
      ${trips.map((t, i) => (t.stops ? '' : directCard(t, i, pax))).join('')}
      ${nDirect < trips.length ? `${nDirect ? heading('Con una escala') : ''}${trips.map((t, i) => (t.stops ? stopCard(t, i, pax) : '')).join('')}` : ''}`
    : `<div class="card empty"><h3>No hay vuelos ese día</h3><p class="muted">Prueba con otra fecha.</p></div>`}
  </section>`;

  const shift = (n) => {
    const next = { ...flow };
    if (stage === 'out') {
      next.dep = addDays(flow.dep, n);
      if (rt && flow.ret < next.dep) next.ret = next.dep;
    } else next.ret = addDays(flow.ret, n);
    setFlow(next);
    render(root);
  };
  $('#prev', root).onclick = () => shift(-1);
  $('#next', root).onclick = () => shift(1);

  $$('.fare', root).forEach((b) => b.addEventListener('click', () => {
    const t = trips[Number(b.dataset.i)];
    const cls = b.dataset.c;
    const segs = t.legs.map((f) => segOf(f, cls));
    if (segs.length > 1) segs.forEach((s, k) => { s.conn = { part: k + 1, of: segs.length, from: t.legs[0].origin, to: t.legs[segs.length - 1].dest, via: t.via }; });
    const next = { ...flow, seats: undefined, active: undefined };
    if (stage === 'out') {
      next.out = segs[0]; delete next.back; delete next.backVia;
      if (segs[1]) next.outVia = segs[1]; else delete next.outVia;
    } else {
      next.back = segs[0];
      if (segs[1]) next.backVia = segs[1]; else delete next.backVia;
    }
    setFlow(next);
    if (rt && stage === 'out') {
      // salto directo a la vuelta; si ese día no hay vuelos, el usuario cambia de fecha
      render(root);
    } else go('/book');
  }));
}
