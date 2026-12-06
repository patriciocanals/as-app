// Mapa de destinos estilo "Explorar" de Google Flights: eliges origen y fecha y ves a dónde puedes volar,
// con vuelos directos y con una escala. Reservar lleva al flujo normal de resultados.
import * as store from '../store.js';
import { $, esc, airport, airportOptions, networkAirports, flagImg, money, fmtDate, fmtDuration, timeStr, arrDayTag, destImageAttrs } from '../util.js';
import { todayISO, addDays, isConfigured } from '../schedule.js';
import { exploreFrom, findTrips, makeIndex, firstDateFrom } from '../network.js';
import { loadCoords, coordsOf, arc, nearLng } from '../geo.js';
import { hydrateImages } from '../images.js';
import { setFlow } from '../flow.js';
import { go } from '../nav.js';
import { hubOf } from './home.js';

const LEAFLET = 'https://cdn.jsdelivr.net/npm/leaflet@1.9.4/dist/';
// Fondo del mapa. CARTO exige desde 2026 una clave API gratuita (https://carto.com/basemaps/apikey): sin ella los tiles
// salen con la marca "API KEY REQUIRED". Si pegas aquí tu clave se usa CARTO (aspecto claro y limpio, con modo oscuro);
// si la dejas vacía se usa OpenStreetMap estándar, que no necesita clave (uso ligero, con atribución).
const CARTO_KEY = '';

function tiles(L) {
  if (CARTO_KEY) {
    const dark = matchMedia('(prefers-color-scheme: dark)').matches;
    return L.tileLayer(`https://{s}.basemaps.cartocdn.com/${dark ? 'dark_all' : 'light_all'}/{z}/{x}/{y}{r}.png?key=${encodeURIComponent(CARTO_KEY)}`, {
      subdomains: 'abcd', maxZoom: 10, attribution: '© OpenStreetMap contributors · © CARTO',
    });
  }
  return L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 10, attribution: '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors',
  });
}

let leafletLoading = null;
let activeMap = null;

function loadLeaflet() {
  if (window.L) return Promise.resolve(window.L);
  leafletLoading ||= new Promise((resolve, reject) => {
    const css = document.createElement('link');
    css.rel = 'stylesheet'; css.href = `${LEAFLET}leaflet.css`;
    document.head.appendChild(css);
    const js = document.createElement('script');
    js.src = `${LEAFLET}leaflet.js`;
    js.onload = () => resolve(window.L);
    js.onerror = () => { leafletLoading = null; reject(new Error('No se pudo cargar Leaflet')); };
    document.head.appendChild(js);
  });
  return leafletLoading;
}

const cityOf = (c) => airport(c).city;

export function render(root) {
  if (activeMap) { try { activeMap.remove(); } catch { /* ya eliminado */ } activeMap = null; }
  const state = store.get();
  const codes = networkAirports();
  if (!codes.length) {
    root.innerHTML = `<section class="section narrow"><div class="card empty"><h1>Mapa de destinos</h1>
      <p class="muted">Aún no hay rutas con los asientos configurados. Cuando las tengas, aquí verás tus destinos en el mapa.</p>
      <a class="btn btn-primary" href="#/admin/routes">Administrar rutas</a></div></section>`;
    return;
  }

  const index = makeIndex(state);
  const today = todayISO();
  const hub = hubOf(state.routes.filter((r) => isConfigured(r.aircraft?.config))) || codes[0];
  const v = { o: codes.includes(hub) ? hub : codes[0], dep: '', stops: 1, pax: 1, sel: '', rt: false, ret: '' };
  v.dep = firstDateFrom(state, v.o, addDays(today, 1), { index }) || addDays(today, 1);
  let entries = [];
  let selTrips = [];
  let L = null;
  let map = null;
  let layer = null;
  let coordsReady = false;
  let touched = false; // el usuario movió o acercó el mapa: no se reencuadra solo
  const cur = state.airline.currency;
  const compact = (n) => `${Math.round(n).toLocaleString('es-ES')} ${cur}`;

  root.innerHTML = `
  <section class="explore">
    <aside class="ex-panel">
      <h1 class="ex-title">Explorar destinos <small class="muted">· ${esc(state.airline.name)}</small></h1>
      <form class="ex-controls" id="exf" onsubmit="return false">
        <label>Origen<select name="o">${airportOptions(codes, v.o)}</select></label>
        <label>Salida<input type="date" name="dep" min="${today}" value="${v.dep}"></label>
        <label>Escalas<select name="stops"><option value="1">Directos y con 1 escala</option><option value="0">Solo directos</option></select></label>
        <label>Pasajeros<input type="number" name="pax" min="1" max="9" value="1" inputmode="numeric"></label>
      </form>
      <div id="ex-body" aria-live="polite"></div>
    </aside>
    <div class="ex-map"><div id="gmap" role="application" aria-label="Mapa de destinos"></div></div>
  </section>`;
  const box = $('.explore', root);

  // ---------- panel: lista de destinos / detalle de un destino ----------
  const missingCodes = () => (coordsReady ? [v.o, ...entries.map((e) => e.code)].filter((c) => !coordsOf(c, state.customAirports)) : []);

  const item = (e) => {
    const a = airport(e.code);
    const tag = e.direct
      ? `Directo · ${fmtDuration(e.direct.duration)}${e.stopCount ? ` · +${e.stopCount} con escala` : ''}`
      : `1 escala en ${esc(cityOf(e.stop.via))} (${e.stop.via}) · ${fmtDuration(e.stop.duration)}`;
    return `<button type="button" class="ex-item ${v.sel === e.code ? 'on' : ''}" data-code="${e.code}">
      <span class="ex-flag">${flagImg(a.cc, 'flag sm')}</span>
      <span class="ex-main"><strong>${esc(a.city)}</strong> <span class="muted">${e.code}</span><small class="${e.direct ? '' : 'stop-txt'}">${tag}</small></span>
      <span class="ex-price">${e.from ? compact(e.from) : '—'}${e.available ? '' : '<small class="pending">Completo</small>'}</span>
    </button>`;
  };

  const tripRow = (t, i) => `<article class="ex-trip card">
    <div class="ex-times"><span class="big">${timeStr(t.depMin)}</span><span aria-hidden="true">→</span><span class="big">${timeStr(t.arrMin)}${arrDayTag(t.arrDayOffset)}</span><span class="muted">${fmtDuration(t.duration)}</span></div>
    <p class="ex-sub">${t.stops ? `<span class="tag stop">1 escala</span> ${esc(cityOf(t.via))} (${t.via}) · ${fmtDuration(t.layover)}` : '<span class="tag">Directo</span>'}
      <span class="muted small">${t.legs.map((f) => esc(f.number)).join(' + ')}</span></p>
    <div class="ex-buy"><span><small class="muted">desde</small> <strong>${t.from ? compact(t.from) : '—'}</strong>${t.available ? '' : ' <span class="pending">Completo</span>'}</span>
      <button type="button" class="btn btn-primary btn-sm" data-book="${i}" ${t.available ? '' : 'disabled'}>Reservar</button></div>
  </article>`;

  function body() {
    const el = $('#ex-body', root);
    if (v.sel) {
      const a = airport(v.sel);
      const o = airport(v.o);
      selTrips = findTrips(state, v.o, v.sel, v.dep, { maxStops: v.stops, pax: v.pax, index });
      el.innerHTML = `
        <button type="button" class="btn btn-link btn-sm" data-back>‹ Todos los destinos</button>
        <div class="ex-photo" ${destImageAttrs(v.sel)}></div>
        <h2 class="ex-dest">${flagImg(a.cc)} ${esc(a.city)} <small class="muted">${v.sel}</small></h2>
        <p class="muted small">${esc(o.city)} (${v.o}) → ${esc(a.city)} (${v.sel}) · ${fmtDate(v.dep, 'short')} · ${v.pax} pasajero${v.pax > 1 ? 's' : ''}</p>
        <div class="ex-rt"><label class="chk"><input type="checkbox" id="rt" ${v.rt ? 'checked' : ''}> Ida y vuelta</label>
          <label ${v.rt ? '' : 'hidden'}>Regreso<input type="date" id="ret" min="${v.dep}" value="${v.ret || addDays(v.dep, 7)}"></label></div>
        ${selTrips.map(tripRow).join('') || '<div class="card empty muted">No hay opciones ese día.</div>'}`;
      hydrateImages(el);
      return;
    }
    selTrips = [];
    if (!entries.length) {
      const next = firstDateFrom(state, v.o, addDays(v.dep, 1), { index });
      el.innerHTML = `<div class="card empty"><p class="muted">No salen vuelos de ${esc(cityOf(v.o))} el ${fmtDate(v.dep, 'short')}.</p>
        ${next ? `<button type="button" class="btn btn-outline" data-jump="${next}">Ir al ${fmtDate(next, 'short')}</button>` : ''}</div>`;
      return;
    }
    const nd = entries.filter((e) => e.direct).length;
    const ns = entries.length - nd;
    const miss = missingCodes();
    el.innerHTML = `${box.classList.contains('nomap') ? '<div class="notice warn">No se pudo cargar el mapa (¿sin conexión?). Puedes seguir usando la lista.</div>' : ''}
      <p class="muted small ex-count">${entries.length} destino${entries.length > 1 ? 's' : ''} desde ${esc(cityOf(v.o))} · ${fmtDate(v.dep, 'short')} · ${nd} directo${nd === 1 ? '' : 's'}${ns ? ` · ${ns} solo con escala` : ''}</p>
      <div class="ex-list">${entries.map(item).join('')}</div>
      ${miss.length ? `<p class="notice warn small">Sin coordenadas, no se dibujan en el mapa: <b>${miss.join(', ')}</b>. Añádelas en Administración → Aeropuertos.</p>` : ''}`;
  }

  // ---------- mapa ----------
  const pin = (html) => L.divIcon({ className: 'pinwrap', html, iconSize: [0, 0] });
  const primary = () => getComputedStyle(document.documentElement).getPropertyValue('--primary').trim() || '#0a3d91';

  function draw(fit) {
    if (!map) return;
    layer.clearLayers();
    const custom = state.customAirports || {};
    const oc = coordsOf(v.o, custom);
    if (!oc) return;
    const place = (code) => { const c = coordsOf(code, custom); return c ? [c[0], nearLng(c[1], oc[1])] : null; };
    const color = primary();
    const pts = [oc];
    L.marker(oc, { icon: pin(`<span class="pin origin">${v.o}</span>`), zIndexOffset: 900, keyboard: false }).addTo(layer);

    for (const e of entries) {
      const p = place(e.code);
      if (!p) continue;
      pts.push(p);
      const on = v.sel === e.code;
      const direct = !!e.direct;
      L.polyline(arc(oc, p), { color: direct ? color : '#8a97ad', weight: on ? 3 : 1.4, opacity: on ? 0.95 : v.sel ? 0.1 : 0.4, dashArray: direct ? null : '5 6', interactive: false }).addTo(layer);
      L.marker(p, {
        icon: pin(`<span class="pin ${direct ? 'direct' : 'stop'}${on ? ' sel' : v.sel ? ' dim' : ''}${e.available ? '' : ' full'}">${e.from ? compact(e.from) : esc(e.code)}</span>`),
        zIndexOffset: on ? 1000 : 0, title: cityOf(e.code), alt: cityOf(e.code),
      }).on('click', () => select(e.code)).addTo(layer);
    }

    // destino elegido: se dibujan los dos tramos de cada escala posible y el punto de enlace
    const sp = v.sel ? place(v.sel) : null;
    const focus = [oc];
    if (sp) {
      focus.push(sp);
      for (const via of [...new Set(selTrips.filter((t) => t.via).map((t) => t.via))]) {
        const vp = place(via);
        if (!vp) continue;
        focus.push(vp);
        L.polyline([...arc(oc, vp), ...arc(vp, sp)], { color: '#d97706', weight: 2.5, opacity: 0.9, dashArray: '2 7', interactive: false }).addTo(layer);
        L.marker(vp, { icon: pin(`<span class="pin via">${via}</span>`), zIndexOffset: 800, keyboard: false, interactive: false }).addTo(layer);
      }
    }
    if (fit) touched = false;
    if (fit) map.fitBounds(v.sel ? focus : pts, { padding: [48, 48], maxZoom: v.sel ? 6 : 5 });
  }

  function select(code) {
    v.sel = code;
    body(); draw(true);
    $('.ex-panel', root).scrollTop = 0;
  }

  function refresh(fit) {
    entries = exploreFrom(state, v.o, v.dep, { maxStops: v.stops, pax: v.pax, index });
    if (v.sel && !entries.some((e) => e.code === v.sel)) v.sel = '';
    body(); draw(fit);
  }

  // ---------- eventos ----------
  $('#exf', root).addEventListener('change', (e) => {
    const f = e.currentTarget;
    const originChanged = e.target.name === 'o';
    v.o = f.o.value; v.stops = Number(f.stops.value); v.pax = Math.max(1, Math.min(9, Number(f.pax.value) || 1));
    v.dep = f.dep.value || v.dep;
    if (originChanged) {
      v.dep = firstDateFrom(state, v.o, v.dep >= today ? v.dep : addDays(today, 1), { index }) || v.dep;
      f.dep.value = v.dep; v.sel = '';
    }
    refresh(true);
  });

  $('#ex-body', root).addEventListener('click', (e) => {
    const t = e.target;
    const code = t.closest('[data-code]');
    if (code) { select(code.dataset.code); return; }
    if (t.closest('[data-back]')) { v.sel = ''; body(); draw(true); return; }
    const jump = t.closest('[data-jump]');
    if (jump) { v.dep = jump.dataset.jump; $('#exf', root).dep.value = v.dep; refresh(true); return; }
    const book = t.closest('[data-book]');
    if (book) {
      const ret = v.rt ? ($('#ret', root)?.value || addDays(v.dep, 7)) : '';
      setFlow({ o: v.o, d: v.sel, dep: v.dep, ret, pax: v.pax, trip: v.rt ? 'rt' : 'ow' });
      go('/results');
    }
  });
  $('#ex-body', root).addEventListener('change', (e) => {
    if (e.target.id === 'rt') { v.rt = e.target.checked; body(); }
    if (e.target.id === 'ret') v.ret = e.target.value;
  });

  refresh(false);

  Promise.all([loadLeaflet(), loadCoords()]).then(([leaflet]) => {
    if (!root.isConnected) return;
    L = leaflet;
    coordsReady = true;
    map = L.map($('#gmap', root), { worldCopyJump: true, minZoom: 1, zoomSnap: 0.5, zoomControl: true });
    activeMap = map;
    tiles(L).addTo(map);
    layer = L.layerGroup().addTo(map);
    map.setView([30, 0], 2);
    for (const ev of ['pointerdown', 'wheel']) $('#gmap', root).addEventListener(ev, () => { touched = true; }, { passive: true });
    new ResizeObserver(() => { map.invalidateSize(); if (!touched) draw(true); }).observe($('.ex-map', root));
    body(); draw(true);
  }).catch(() => { box.classList.add('nomap'); body(); });
}
