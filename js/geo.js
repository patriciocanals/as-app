// Geografía para el mapa: coordenadas de aeropuertos y arcos entre ellos. Funciones puras, sin DOM.
//
// Las coordenadas vienen de js/coords.js (todos los códigos IATA del mundo, ~65 KB comprimido). Ese archivo se carga
// solo al abrir el mapa. Un aeropuerto personalizado puede traer su propio lat/lng (Administración → Aeropuertos),
// que tiene prioridad sobre la tabla.

let table = null;

/** "MAD:40.47,-3.56\n…" -> Map(IATA -> [lat, lng]). */
export function parseCoords(raw) {
  const map = new Map();
  for (const line of String(raw).split('\n')) {
    const m = /^([A-Z]{3}):(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)$/.exec(line.trim());
    if (m) map.set(m[1], [Number(m[2]), Number(m[3])]);
  }
  return map;
}

export async function loadCoords() {
  if (!table) table = parseCoords((await import('./coords.js')).COORDS_RAW);
  return table;
}

const valid = (lat, lng) => Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180;

/** [lat, lng] de un aeropuerto o null si no se conoce. `custom` = state.customAirports. */
export function coordsOf(code, custom = {}, tbl = table) {
  const c = custom?.[code];
  if (c && valid(c.lat, c.lng)) return [c.lat, c.lng];
  return tbl?.get(code) || null;
}

/** Desplaza la longitud ±360° para que quede a menos de 180° de `ref`: la línea toma el camino corto (p. ej. por el Pacífico). */
export function nearLng(lng, ref) {
  let x = lng;
  while (x - ref > 180) x -= 360;
  while (x - ref < -180) x += 360;
  return x;
}

/** Curva (Bézier cuadrática) entre dos puntos [lat, lng], abombada hacia el norte. Incluye los extremos exactos. */
export function arc(a, b, steps = 28) {
  const dLat = b[0] - a[0];
  const dLng = b[1] - a[1];
  let px = -dLng;
  let py = dLat;                       // perpendicular al segmento
  if (px < 0) { px = -px; py = -py; }  // elige el lado que sube hacia el norte
  const k = 0.18;
  const ctl = [(a[0] + b[0]) / 2 + px * k, (a[1] + b[1]) / 2 + py * k];
  const pts = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const u = 1 - t;
    pts.push([
      Math.max(-85, Math.min(85, u * u * a[0] + 2 * u * t * ctl[0] + t * t * b[0])),
      u * u * a[1] + 2 * u * t * ctl[1] + t * t * b[1],
    ]);
  }
  pts[0] = a; pts[steps] = b;
  return pts;
}
