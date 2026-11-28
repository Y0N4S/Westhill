// Navigation in the 3D view: find a place or address, plan a route for walking, cycling or
// driving, and guide along it (next turn, distance left, time left, re-planning when you leave the
// route, arrival).
//   Places: points of interest in the loaded area first, then OpenStreetMap's Nominatim search
//     (near where you are), as you press Enter.
//   Routes: the OSRM servers of FOSSGIS (routing.openstreetmap.de), with a foot, bike or car
//     profile, which give the line to follow and its turns.
// Both are free public services on OpenStreetMap data, used lightly: one request per search or route.

import { searchPlaces } from "./search.js";

const PROFILE = { walk: "routed-foot", bike: "routed-bike", drive: "routed-car" };
const norm = (s) => s.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();

// Places matching `query`, anywhere: points of interest in the loaded area ([{ name, lon, lat,
// kind }]) whose name contains it, then the map's own towns, cities, regions and countries (its
// search index), then OpenStreetMap's Nominatim (streets, addresses and anything else, anywhere,
// favouring places near `near` [lon, lat]).
// online: false for just the first two (as you type; Nominatim only on Enter, as it asks).
export async function findPlaces(query, near, local = [], online = true) {
  const q = norm(query.trim());
  if (q.length < 2) return [];
  const [lon, lat] = near;
  const mine = local.filter((p) => p.name && norm(p.name).includes(q))
    .map((p) => ({ ...p, dist: distM([lon, lat], [p.lon, p.lat]) }))
    .sort((a, b) => a.dist - b.dist)
    .filter((p, i, all) => !all.slice(0, i).some((o) => o.name === p.name && distM([o.lon, o.lat], [p.lon, p.lat]) < 150))   // one stop per pair
    .slice(0, 4)
    .map((p) => ({ name: p.name, detail: `${p.kind ? `${p.kind.replace(/_/g, " ")} · ` : ""}${fmtDist(p.dist)} away`, lon: p.lon, lat: p.lat }));
  // The map's own places, worldwide (the biggest first).
  const index = (await searchPlaces(query, 5).catch(() => [])).filter((p) => p.lon != null)
    .map((p) => ({ name: p.name, detail: `${p.kind}${p.context && p.context !== "Country" ? ` · ${p.context}` : ""} · ${fmtDist(distM([lon, lat], [p.lon, p.lat]))} away`,
      lon: p.lon, lat: p.lat }));
  mine.push(...index.filter((p) => !mine.some((m) => m.name === p.name && distM([m.lon, m.lat], [p.lon, p.lat]) < 2000)));
  // Whole-name matches first, then names starting with what's typed, then the rest (each kept in
  // its order: nearby first, then the biggest places).
  const rank = (p) => { const n = norm(p.name); return n === q || n.startsWith(`${q} (`) ? 0 : n.startsWith(q) ? 1 : 2; };
  const order = (list) => list.map((p, i) => [p, i]).sort((a, b) => rank(a[0]) - rank(b[0]) || a[1] - b[1]).map(([p]) => p);
  if (!online) return order(mine);
  const d = 1;
  const url = `https://nominatim.openstreetmap.org/search?format=jsonv2&limit=6&addressdetails=0&q=${encodeURIComponent(query)}`
    + `&viewbox=${lon - d},${lat + d},${lon + d},${lat - d}`;
  let found = [];
  try {
    const res = await fetch(url, { headers: { Accept: "application/json" } });
    if (res.ok) found = (await res.json()).map((r) => {
      const [name, ...rest] = r.display_name.split(", ");
      const at = [+r.lon, +r.lat];
      return { name, detail: `${rest.slice(0, 3).join(", ")} · ${fmtDist(distM(near, at))} away`, lon: at[0], lat: at[1] };
    });
  } catch { /* offline: local places only */ }
  const seen = new Set(mine.map((p) => `${p.lon.toFixed(4)},${p.lat.toFixed(4)}`));
  const fresh = found.filter((p) => !seen.has(`${p.lon.toFixed(4)},${p.lat.toFixed(4)}`)
    && !mine.some((m) => m.name === p.name && distM([m.lon, m.lat], [p.lon, p.lat]) < 2000));
  return order([...mine, ...fresh]).slice(0, 10);
}

// A route from `from` to `to` ([lon, lat]) for a way of travel. Returns { coords: [[lon, lat]],
// cum: metres along at each point, distance (m), duration (s), steps: [{ text, at (metres
// along), lon, lat }] }, or throws.
export async function planRoute(from, to, travel) {
  const url = `https://routing.openstreetmap.de/${PROFILE[travel] || PROFILE.walk}/route/v1/driving/`
    + `${from[0]},${from[1]};${to[0]},${to[1]}?overview=full&geometries=geojson&steps=true`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`route: ${res.status}`);
  const data = await res.json();
  if (data.code !== "Ok" || !data.routes?.length) throw new Error(data.message || "no route");
  const r = data.routes[0], coords = r.geometry.coordinates;
  const cum = [0];
  for (let i = 1; i < coords.length; i++) cum.push(cum[i - 1] + distM(coords[i - 1], coords[i]));
  // Each turn, at its distance along the line.
  const steps = [];
  let walked = 0;
  for (const s of r.legs[0].steps) {
    const [lon, lat] = s.maneuver.location;
    steps.push({ text: instruction(s), at: nearestAlong(coords, cum, [lon, lat], walked), lon, lat, type: s.maneuver.type, modifier: s.maneuver.modifier });
    walked = steps[steps.length - 1].at;
  }
  return { coords, cum, distance: cum[cum.length - 1], duration: r.duration, steps };
}

// Where you are on the route: { along (m from the start), off (m from the line), left (m to go),
// next (the next turn), toNext (m to it) }.
export function progress(route, here, hint = 0) {
  const { coords, cum } = route;
  // Look near where you were first (a route can pass the same spot twice), then everywhere.
  const search = (near) => {
    let best = { d: Infinity, along: 0 };
    for (let i = 1; i < coords.length; i++) {
      if (near && (cum[i] < hint - 150 || cum[i - 1] > hint + 400)) continue;
      const p = closest(coords[i - 1], coords[i], here), d = distM(p.pt, here);
      if (d < best.d) best = { d, along: cum[i - 1] + p.t * (cum[i] - cum[i - 1]) };
    }
    return best;
  };
  let best = search(true);
  if (best.d > 30) best = search(false);
  const next = route.steps.find((s) => s.at > best.along + 3) || route.steps[route.steps.length - 1];
  return { along: best.along, off: best.d, left: Math.max(0, route.distance - best.along), next, toNext: Math.max(0, next.at - best.along) };
}

export function fmtDist(m) {
  return m < 950 ? `${Math.max(5, Math.round(m / 10) * 10)} m` : `${(m / 1000).toFixed(m < 9500 ? 1 : 0)} km`;
}
export function fmtTime(s) {
  const m = Math.max(1, Math.round(s / 60));
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`;
}

// ---------- helpers ----------
function distM([lon1, lat1], [lon2, lat2]) {
  const k = Math.PI / 180, x = (lon2 - lon1) * k * Math.cos(((lat1 + lat2) / 2) * k), y = (lat2 - lat1) * k;
  return Math.hypot(x, y) * 6371000;
}
function closest(a, b, p) {
  const k = Math.cos((p[1] * Math.PI) / 180);
  const ax = a[0] * k, bx = b[0] * k, px = p[0] * k;
  const vx = bx - ax, vy = b[1] - a[1], l2 = vx * vx + vy * vy || 1e-18;
  const t = Math.max(0, Math.min(1, ((px - ax) * vx + (p[1] - a[1]) * vy) / l2));
  return { t, pt: [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])] };
}
function nearestAlong(coords, cum, p, from) {
  let best = { d: Infinity, along: from };
  for (let i = 1; i < coords.length; i++) {
    if (cum[i] < from - 1) continue;
    const c = closest(coords[i - 1], coords[i], p), d = distM(c.pt, p);
    if (d < best.d - 0.01) best = { d, along: cum[i - 1] + c.t * (cum[i] - cum[i - 1]) };
  }
  return best.along;
}
function instruction(s) {
  const m = s.maneuver, name = s.name ? ` onto ${s.name}` : "", on = s.name ? ` on ${s.name}` : "";
  const dir = { left: "left", right: "right", "slight left": "slightly left", "slight right": "slightly right",
    "sharp left": "sharp left", "sharp right": "sharp right", straight: "straight on", uturn: "round" }[m.modifier] || "";
  switch (m.type) {
    case "depart": return `Head off${on}`;
    case "arrive": return "Arrive at your destination";
    case "turn": case "end of road": return m.modifier === "uturn" ? `Turn round${on}` : `Turn ${dir}${name}`;
    case "continue": case "new name": return `Continue ${dir || "straight on"}${name}`;
    case "merge": return `Merge ${dir}${name}`;
    case "on ramp": return `Take the ramp ${dir}${name}`;
    case "off ramp": return `Take the exit ${dir}${name}`;
    case "fork": return `Keep ${dir}${name}`;
    case "roundabout": case "rotary": return `At the roundabout, take exit ${s.maneuver.exit || 1}${name}`;
    case "exit roundabout": case "exit rotary": return `Leave the roundabout${name}`;
    default: return dir ? `Go ${dir}${name}` : `Continue${on}`;
  }
}
