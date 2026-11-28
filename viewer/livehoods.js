// Neighbourhoods of a city outside Canada, loaded live from OpenStreetMap.
//  1. Overpass API: the administrative areas and mapped place areas (boroughs, suburbs, quarters,
//     neighbourhoods) around the city. They are grouped by kind; the group that covers most of
//     the city with the fewest pieces wins, the way a city is usually divided up.
//  2. If Overpass is busy or has nothing: the named neighbourhood points in the street-map tiles,
//     each given the part of the city nearest to it.
// Results are kept in the browser, so each city is looked up once.
import * as maplibregl from "./lib/maplibre-gl.mjs";

const OVERPASS = "https://overpass-api.de/api/interpreter";
const OVERPASS_WAIT = 12000;   // ms before giving up on a busy Overpass server
const PLACES = "borough|suburb|quarter|neighbourhood";
const STORE = "hoods:v1:";
const cache = new Map();

export function liveHoods(city, style) {
  const key = city.properties.bbox.join(",");
  if (!cache.has(key)) {
    let stored = null;
    try { stored = JSON.parse(localStorage.getItem(STORE + key)); } catch { /* not stored */ }
    // Only real boundaries are kept for good; a fallback result is retried next visit.
    const p = stored ? Promise.resolve(stored) : load(city, style).then(({ hoods, real }) => {
      if (real) try { localStorage.setItem(STORE + key, JSON.stringify(hoods)); } catch { /* storage full */ }
      return hoods;
    });
    cache.set(key, p);
    p.catch(() => cache.delete(key));   // try again next time
  }
  return cache.get(key);
}

async function load(city, style) {
  let hoods = [], answered = false;
  try { hoods = await fromOverpass(city); answered = true; }
  catch (err) { console.warn("Overpass:", err.message); }
  if (hoods.length >= 2) return { hoods, real: true };
  const approx = await fromTiles(city, style);
  // Overpass answered with nothing usable and the tiles have nothing either: that's final.
  return { hoods: approx, real: answered && !approx.length };
}

async function fromOverpass(city) {
  const [w, s, e, n] = city.properties.bbox;
  const bbox = `${s},${w},${n},${e}`;
  const query = `[out:json][timeout:25];(
    relation["boundary"="administrative"]["admin_level"~"^(7|8|9|10|11)$"]["name"](${bbox});
    relation["place"~"^(${PLACES})$"]["name"](${bbox});
    way["place"~"^(${PLACES})$"]["name"](${bbox});
  );out geom;`;
  const r = await fetch(OVERPASS, { method: "POST", body: new URLSearchParams({ data: query }),
    signal: AbortSignal.timeout(OVERPASS_WAIT) });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return pick(city, (await r.json()).elements || []);
}

// ---------- fallback: neighbourhood points from the street-map tiles ----------
async function fromTiles(city, style) {
  const [w, s, e, n] = city.properties.bbox;
  // Load the city's tiles at a zoom where neighbourhood names are included (or as close as a
  // 4096-pixel off-screen map allows), keeping only the place-name layer.
  const span = Math.max(mercX(e) - mercX(w), mercY(n) - mercY(s)) / (2 * Math.PI);   // fraction of the world
  const zoom = Math.min(14, Math.log2(4096 / (512 * span)));
  const width = Math.max(256, Math.min(4096, Math.round(512 * 2 ** zoom * (mercX(e) - mercX(w)) / (2 * Math.PI))));
  const height = Math.max(256, Math.min(4096, Math.round(512 * 2 ** zoom * (mercY(n) - mercY(s)) / (2 * Math.PI))));
  const placeStyle = { ...style, layers: style.layers.filter((l) => l.id === "background" || l["source-layer"] === "place")
    .map((l) => ({ ...l, minzoom: 0, layout: { ...l.layout, visibility: "visible" } })) };
  const box = document.createElement("div");
  box.style.cssText = `position:fixed;left:-${width + 100}px;top:0;width:${width}px;height:${height}px;`;
  document.body.append(box);
  const m = new maplibregl.Map({ container: box, style: placeStyle, center: [(w + e) / 2, (s + n) / 2], zoom,
    interactive: false, attributionControl: false, pixelRatio: 1, fadeDuration: 0 });
  try {
    await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error("map tiles took too long")), 30000);
      m.once("idle", () => { clearTimeout(t); resolve(); });
    });
    const cityPolys = polysOf(city.geometry);
    // One kind of place only, the broadest that splits the city in at least 3 (Paris: its
    // arrondissements, not the quarters inside them as well).
    const byClass = { suburb: new Map(), quarter: new Map(), neighbourhood: new Map() };
    for (const f of m.querySourceFeatures("osm", { sourceLayer: "place" })) {
      const name = f.properties["name:en"] || f.properties.name, group = byClass[f.properties.class];
      if (!group || !name || group.has(name) || f.geometry.type !== "Point") continue;
      if (inside(f.geometry.coordinates, cityPolys)) group.set(name, { name, pt: f.geometry.coordinates });
    }
    const groups = Object.values(byClass).map((g) => [...g.values()]);
    const points = groups.find((g) => g.length >= 3) || groups.find((g) => g.length >= 2) || [];
    return points.length >= 2 ? nearestAreas(city, points) : [];
  } finally {
    m.remove();
    box.remove();
  }
}
const mercX = (lon) => lon * Math.PI / 180;
const mercY = (lat) => Math.log(Math.tan(Math.PI / 4 + lat * Math.PI / 360));

// Each point gets the part of the city closer to it than to any other point (a Voronoi cell,
// cut to the city). Worked in local metres so "closer" is true distance.
function nearestAreas(city, points) {
  const [w, s, e, n] = city.properties.bbox;
  const k = Math.cos(((s + n) / 2) * Math.PI / 180);
  const fwd = ([x, y]) => [x * k, y], back = ([x, y]) => [x / k, y];
  const pts = points.map((p) => fwd(p.pt));
  const pad = Math.max((e - w) * k, n - s);
  const frame = [[w * k - pad, s - pad], [e * k + pad, s - pad], [e * k + pad, n + pad], [w * k - pad, n + pad]];
  const cityRings = polysOf(city.geometry).map((p) => p[0].slice(0, -1).map(fwd));
  const used = new Map(), feats = [];
  points.forEach((p, i) => {
    // The cell: the frame cut by the half-plane "closer to i than to j" for every other point.
    let cell = frame;
    pts.forEach((q, j) => { if (j !== i && cell.length) cell = clipHalf(cell, pts[i], q); });
    const polys = [];
    for (const ring of cityRings) {
      const part = clipConvex(ring, cell);
      if (part.length >= 3) polys.push([[...part, part[0]].map(back).map(round5)]);
    }
    if (!polys.length) return;
    const base = slug(p.name), c = (used.get(base) || 0) + 1;
    used.set(base, c);
    feats.push({ type: "Feature",
      properties: { id: c === 1 ? base : `${base}-${c}`, name: p.name, bbox: bboxOf(polys) },
      geometry: polys.length === 1 ? { type: "Polygon", coordinates: polys[0] } : { type: "MultiPolygon", coordinates: polys } });
  });
  return feats.sort((a, b) => a.properties.name.localeCompare(b.properties.name, undefined, { numeric: true }));
}
const round5 = ([x, y]) => [Math.round(x * 1e5) / 1e5, Math.round(y * 1e5) / 1e5];

// Keep the part of a polygon closer to a than to b.
function clipHalf(poly, a, b) {
  const nx = b[0] - a[0], ny = b[1] - a[1];
  const c = (nx * (a[0] + b[0]) + ny * (a[1] + b[1])) / 2;
  return clipLine(poly, (p) => c - (nx * p[0] + ny * p[1]));
}
// Sutherland–Hodgman: keep the part of `poly` where side(p) >= 0.
function clipLine(poly, side) {
  const out = [];
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i], q = poly[(i + 1) % poly.length], sp = side(p), sq = side(q);
    if (sp >= 0) out.push(p);
    if ((sp >= 0) !== (sq >= 0)) {
      const t = sp / (sp - sq);
      out.push([p[0] + t * (q[0] - p[0]), p[1] + t * (q[1] - p[1])]);
    }
  }
  return out;
}
// Cut any polygon to a convex one, one edge at a time.
function clipConvex(poly, convex) {
  const ccw = convex.reduce((a, [x1, y1], i) => { const [x2, y2] = convex[(i + 1) % convex.length]; return a + x1 * y2 - x2 * y1; }, 0) > 0;
  let out = poly;
  for (let i = 0; i < convex.length && out.length; i++) {
    const [ax, ay] = convex[i], [bx, by] = convex[(i + 1) % convex.length];
    const sgn = ccw ? 1 : -1;
    out = clipLine(out, (p) => sgn * ((bx - ax) * (p[1] - ay) - (by - ay) * (p[0] - ax)));
  }
  return out;
}

// ---------- geometry ----------
const ringArea = (r) => Math.abs(r.reduce((a, [x1, y1], i) => { const [x2, y2] = r[(i + 1) % r.length]; return a + x1 * y2 - x2 * y1; }, 0)) / 2;
function insideRing([x, y], ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
const polysOf = (g) => (g.type === "Polygon" ? [g.coordinates] : g.coordinates);
const inside = (pt, polys) => polys.some((p) => insideRing(pt, p[0]) && !p.slice(1).some((h) => insideRing(pt, h)));
const polysArea = (polys) => polys.reduce((a, p) => a + ringArea(p[0]) - p.slice(1).reduce((b, h) => b + ringArea(h), 0), 0);

// Join a relation's member ways into closed rings.
function joinRings(lines) {
  const rings = [], open = lines.filter((l) => l.length > 1).map((l) => [...l]);
  const same = (a, b) => a[0] === b[0] && a[1] === b[1];
  while (open.length) {
    let ring = open.pop();
    let grew = true;
    while (!same(ring[0], ring[ring.length - 1]) && grew) {
      grew = false;
      for (let i = 0; i < open.length; i++) {
        const l = open[i], end = ring[ring.length - 1];
        if (same(end, l[0])) ring = ring.concat(l.slice(1));
        else if (same(end, l[l.length - 1])) ring = ring.concat([...l].reverse().slice(1));
        else continue;
        open.splice(i, 1);
        grew = true;
        break;
      }
    }
    if (ring.length >= 4 && same(ring[0], ring[ring.length - 1])) rings.push(ring);
  }
  return rings;
}

function toPolys(el) {
  const pt = (g) => [g.lon, g.lat];
  if (el.type === "way") {
    const ring = (el.geometry || []).map(pt);
    return ring.length >= 4 ? [[ring]] : null;
  }
  const lines = (role) => el.members.filter((m) => m.type === "way" && m.geometry && (m.role || "outer") === role)
    .map((m) => m.geometry.map(pt));
  const outers = joinRings(lines("outer"));
  if (!outers.length) return null;
  const polys = outers.map((o) => [o]);
  for (const hole of joinRings(lines("inner"))) {
    const host = polys.find((p) => insideRing(hole[0], p[0]));
    if (host) host.push(hole);
  }
  return polys;
}

function bboxOf(polys) {
  let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity;
  for (const p of polys) for (const [x, y] of p[0]) { w = Math.min(w, x); e = Math.max(e, x); s = Math.min(s, y); n = Math.max(n, y); }
  return [w, s, e, n].map((v) => Math.round(v * 1e5) / 1e5);
}

// Points spread over a shape, for estimating overlaps without polygon clipping.
function samples(polys, bbox, count = 900) {
  const [w, s, e, n] = bbox, k = Math.ceil(Math.sqrt(count)), pts = [];
  for (let i = 0; i < k; i++) for (let j = 0; j < k; j++) {
    const p = [w + (e - w) * (i + 0.5) / k, s + (n - s) * (j + 0.5) / k];
    if (inside(p, polys)) pts.push(p);
  }
  return pts;
}

const slug = (t) => t.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "x";

// ---------- choosing the city's neighbourhoods ----------
function pick(city, elements) {
  const cityPolys = polysOf(city.geometry);
  const cityArea = polysArea(cityPolys);
  const citySamples = samples(cityPolys, city.properties.bbox);
  if (!citySamples.length) return [];

  const groups = new Map();   // kind -> candidates
  for (const el of elements) {
    const t = el.tags || {};
    if (!t.name) continue;
    const polys = toPolys(el);
    if (!polys) continue;
    const area = polysArea(polys);
    if (area > cityArea * 0.7 || area < cityArea * 0.0005) continue;   // the city itself or bigger; slivers
    const bbox = bboxOf(polys);
    const own = samples(polys, bbox, 100);
    if (own.length && own.filter((p) => inside(p, cityPolys)).length / own.length < 0.6) continue;   // mostly outside
    const kind = t.boundary === "administrative" ? `admin${t.admin_level}` : "place";
    if (!groups.has(kind)) groups.set(kind, []);
    groups.get(kind).push({ name: t["name:en"] || t.name, polys, bbox, area });
  }

  let best = null;
  for (const [kind, items] of groups) {
    if (items.length < 2) continue;
    const covered = citySamples.filter((p) => items.some((c) => inside(p, c.polys))).length / citySamples.length;
    if (covered < 0.6) continue;
    // Prefer fewer, bigger pieces (an admin split over loose place areas when both cover the city).
    const score = items.length + (kind === "place" ? 1000 : 0);
    if (!best || score < best.score) best = { kind, items, score };
  }
  if (!best) return [];

  const used = new Map();
  return best.items.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true })).map((c) => {
    const base = slug(c.name), n = (used.get(base) || 0) + 1;
    used.set(base, n);
    return { type: "Feature",
      properties: { id: n === 1 ? base : `${base}-${n}`, name: c.name, bbox: c.bbox },
      geometry: c.polys.length === 1 ? { type: "Polygon", coordinates: c.polys[0] } : { type: "MultiPolygon", coordinates: c.polys } };
  });
}
