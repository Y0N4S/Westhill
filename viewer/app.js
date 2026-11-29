import * as maplibregl from "./lib/maplibre-gl.mjs";
import { buildStyle } from "./style.js";
import { requireUser, logOut, saveActivity, setExtraState, saveMyPlaces } from "./auth.js";

// Accounts: signed-out visitors go to the login page; a returning user with no place in the
// address continues where they left off.
const user = await requireUser();
window.__user = user;   // My places in 3D read the account's home and work
const openedPlain = !location.hash;   // no link to a place: the day starts at home or work (My places)
// Places saved by older versions: before the map covered the world there was no country (they
// are all in Canada, version 1); before districts there was no district step (version 2).
function savedPath(p) {
  if (!p?.startsWith("#/")) return p;
  const v = user?.user_metadata?.path_v || 1;
  let parts = p.slice(2).split("/").filter(Boolean);
  if (v < 2) parts = ["CA", ...parts];
  if (v < 3 && parts.length > 2) parts.splice(2, 0, WHOLE);   // the district step, skipped
  return "#/" + parts.join("/");
}
if (user) {
  const last = savedPath(user.user_metadata?.last_path);
  if (!location.hash && last && last.startsWith("#/")) history.replaceState(null, "", last);
  document.getElementById("account").hidden = false;
  document.getElementById("account").title = `Signed in as ${user.email}`;
  // Log out from the map or from either 3D mode, saving where the user is first.
  const doLogOut = () => logOut(user, location.hash || "#/", document.getElementById("here").textContent);
  document.getElementById("account").addEventListener("click", doLogOut);
  document.getElementById("v3-logout").hidden = false;
  document.getElementById("v3-logout").addEventListener("click", doLogOut);
  // People: friends, messages and calls (loaded after the map, so it doesn't slow the start).
  import("./social.js").then((m) => m.initSocial(user, { getView, applyView, stopFollowing, onLocalChange }))
    .catch((err) => console.warn("People unavailable:", err));
  // Every save also records the 3D view, if one is open, so it can be reopened next time.
  setExtraState(() => {
    const s = view3d?.get3DState();
    return { last_3d: s ? { path: location.hash || "#/", ...s } : null };
  });
}

const protocol = new pmtiles.Protocol();
maplibregl.addProtocol("pmtiles", protocol.tile);

const $ = (id) => document.getElementById(id);
const fmt = new Intl.NumberFormat("en-CA");
const plural = (n, word, many = word + "s") => `${fmt.format(n)} ${n === 1 ? word : many}`;
// Id for a level a place doesn't have: "the whole city" (no neighbourhoods mapped) or "the
// whole country" (no regions). That step has no screen of its own and is skipped.
const WHOLE = "_";
const WORLD = [[-170, -56], [180, 78]];
const CA = "CA";                // Canada has its own detailed shapes, down to postal codes
const PALETTE = ["#e8a87c", "#9cc5a1", "#a9b8e0", "#e6c36a", "#d79fc2", "#8fc9c9", "#c9b38f",
  "#b7a6db", "#e59a9a", "#a7c97f", "#9fb4c7", "#e2b28b", "#c4a5a5", "#9ed0b8"];

// The clickable levels, from coarsest to finest. "prov" is a country's regions (Canada's
// provinces and territories); postal codes exist only in Canada.
// "dist" is a region's districts, where a sparse region has them (rule 5 of the world extraction).
const LEVELS = ["country", "prov", "dist", "city", "hood", "pc"];
// Only two things are ever on screen: the selected area (drawn as an outline, the "frame") and
// the parts it is made of (the buttons). Everything else is cleared.
//   active  - parts drawn as solid shapes (Canada, province and city levels: no street map)
//   overlay - parts drawn lightly over the street map (inside a neighbourhood)
//   frame   - the selected area's outline
const MODES = {
  active:  { base: 0.8,  hover: 1,    line: "#ffffff", width: 1.4 },
  overlay: { base: 0.12, hover: 0.38, line: "rgba(31,29,26,0.55)", width: 1 },
  frame:   { base: 0,    hover: 0,    line: "#1f1d1a", width: 2.4 },
};
const BG = "#f7f6f2";
const SHAPES = "shapes";
const WORLD_SHAPES = "shapes/world";

// ---------- data ----------
// Data files are stored gzip-compressed (name + ".gz", see scripts/pack.py) and unpacked here.
const cache = new Map();
async function getJSON(url) {
  if (!cache.has(url)) {
    cache.set(url, fetch(`${url}.gz`).then((r) => {
      if (!r.ok) throw new Error(`${url}: ${r.status}`);
      return new Response(r.body.pipeThrough(new DecompressionStream("gzip"))).json();
    }));
  }
  try { return await cache.get(url); } catch (e) { cache.delete(url); throw e; }
}
const fc = (features) => ({ type: "FeatureCollection", features });
const EMPTY = fc([]);

const isEmpty = (f) => f.properties.cities === 0;
function colorize(collection) {
  // Places with no mapped cities are grey (and can't be opened).
  collection.features.forEach((f, i) => { f.properties.color = isEmpty(f) ? "#dcd8cf" : PALETTE[i % PALETTE.length]; });
  return collection;
}

// Keep only the biggest polygon of a multi-part shape so it gets one label.
function largestPart(f) {
  const g = f.geometry;
  if (g.type !== "MultiPolygon") return f;
  const area = (ring) => Math.abs(ring.reduce((s, [x1, y1], i) => {
    const [x2, y2] = ring[(i + 1) % ring.length];
    return s + x1 * y2 - x2 * y1;
  }, 0));
  const best = g.coordinates.reduce((a, b) => (area(b[0]) > area(a[0]) ? b : a));
  return { type: "Feature", properties: f.properties, geometry: { type: "Polygon", coordinates: best } };
}

// ---------- map ----------
const LOCAL_TILES = "tiles/canada.pmtiles";
// The .ready marker is written only after Planetiler finishes, so a half-built file is never used.
const offline = await fetch(`${LOCAL_TILES}.ready`, { method: "HEAD" }).then((r) => r.ok).catch(() => false);
const style = offline
  ? buildStyle(`pmtiles://${LOCAL_TILES}`)
  : buildStyle("https://tiles.openfreemap.org/planet",
      '<a href="https://openfreemap.org" target="_blank">OpenFreeMap</a> © OpenStreetMap contributors');
document.title += offline ? " (offline)" : " (online map)";

const map = new maplibregl.Map({
  container: "map", style, bounds: WORLD, fitBoundsOptions: { padding: 30 },
  attributionControl: { compact: true },
});

// Keep zoomed shapes clear of the floating box at the top (it covers more of a phone screen).
function padding(extra = 0) {
  const hud = $("hud").getBoundingClientRect();
  const narrow = innerWidth < 600;
  const side = narrow ? 16 : 40;
  return { top: (narrow ? hud.bottom + 16 : side) + extra, bottom: side + extra, left: side + extra,
    right: side + (narrow ? 0 : 40) + extra };
}
window.map = map; // handy for poking at the map from the browser console
import("./search.js").then((m) => m.initSearch((hash) => { location.hash = hash; }, goToPoint,
  () => { const c = map.getCenter(); return [c.lng, c.lat]; }));
// Home and work (My places): kept on the account when signed in.
import("./places.js").then((m) => m.initPlaces({ user, save: user ? (places) => saveMyPlaces(user, places) : null,
  go: (lon, lat, name) => { close3DView(); goToPoint(lon, lat, name); },
  near: () => { const c = map.getCenter(); return [c.lng, c.lat]; }, style }));

// A street or address picked in the search: a pin there, and the neighbourhood (or town) it's in.
let searchPin = null;
async function goToPoint(lon, lat, name) {
  searchPin?.remove();
  searchPin = new maplibregl.Marker({ color: "#2f7de1" }).setLngLat([lon, lat])
    .setPopup(new maplibregl.Popup({ offset: 28, closeButton: false }).setText(name)).addTo(map);
  $("loading").textContent = "Finding the place…";
  $("loading").style.display = "block";
  const where = await locate(lon, lat).catch(() => null);
  $("loading").style.display = "none";
  $("loading").textContent = "Loading…";
  if (where) go(...where);
  else map.flyTo({ center: [lon, lat], zoom: 15 });
  searchPin.togglePopup();
}
map.addControl(new maplibregl.NavigationControl({ visualizePitch: false }), "top-right");
map.addControl(new maplibregl.ScaleControl({ unit: "metric" }), "bottom-left");

let path = [null, null, null, null, null, null];   // selected id per level
let data = { country: EMPTY };               // FeatureCollection currently shown per level
let hovered = null;                    // { level, id }

let baseLayers = [];   // the street map's layers; shown only inside a neighbourhood or postal code
function setBasemap(on) {
  for (const id of baseLayers) map.setLayoutProperty(id, "visibility", on ? "visible" : "none");
  map.setPaintProperty("background", "background-color", BG);
}

// Cover everything outside `f` so only that area's street map shows (null = no mask).
function setMask(f) {
  const vis = f ? "visible" : "none";
  map.setLayoutProperty("mask", "visibility", vis);
  if (!f) return;
  const signedArea = (ring) => ring.reduce((s, [x1, y1], i) => {
    const [x2, y2] = ring[(i + 1) % ring.length];
    return s + x1 * y2 - x2 * y1;
  }, 0);
  const polys = f.geometry.type === "Polygon" ? [f.geometry.coordinates] : f.geometry.coordinates;
  // World (counter-clockwise) with the area's outer rings cut out as holes (clockwise).
  const holes = polys.map((p) => (signedArea(p[0]) > 0 ? [...p[0]].reverse() : p[0]));
  const world = [[-180, -85], [180, -85], [180, 85], [-180, 85], [-180, -85]];
  map.getSource("mask").setData({ type: "Feature", properties: {},
    geometry: { type: "Polygon", coordinates: [world, ...holes] } });
}

map.on("load", async () => {
  // Street-map layers (everything in the style except the background). Place names stay
  // hidden for good because our shapes carry their own labels.
  baseLayers = map.getStyle().layers.map((l) => l.id)
    .filter((id) => !["background", "place-major", "place-minor"].includes(id));
  for (const id of ["place-major", "place-minor"]) map.setLayoutProperty(id, "visibility", "none");

  // Everything below is added on top of the street map; the mask sits between the two.
  map.addSource("mask", { type: "geojson", data: EMPTY });
  map.addLayer({ id: "mask", type: "fill", source: "mask", paint: { "fill-color": BG } });
  setBasemap(false);
  setMask(null);

  for (const L of LEVELS) {
    map.addSource(L, { type: "geojson", data: EMPTY, promoteId: "id", attribution: L !== "country" ? undefined
      : '<a href="https://overturemaps.org" target="_blank">Overture Maps</a> · <a href="https://www.openstreetmap.org/copyright" target="_blank">© OpenStreetMap contributors</a>' });
    map.addSource(`${L}-labels`, { type: "geojson", data: EMPTY });
    map.addSource(`${L}-dots`, { type: "geojson", data: EMPTY, promoteId: "id" });
  }
  map.addSource("addr", { type: "geojson", data: EMPTY });

  for (const L of LEVELS) {
    map.addLayer({ id: `${L}-fill`, type: "fill", source: L, paint: { "fill-color": ["get", "color"] } });
    map.addLayer({ id: `${L}-line`, type: "line", source: L, layout: { "line-join": "miter" } });
    // Shapes too small to see at this level (a 2 km town in a 900 km region, a tiny island
    // country) also get a dot, so there's something to click.
    map.addLayer({ id: `${L}-dot`, type: "circle", source: `${L}-dots`, paint: {
      "circle-color": ["get", "color"], "circle-radius": 6,
      "circle-stroke-color": "#ffffff", "circle-stroke-width": 1.5 } });
  }
  for (const L of LEVELS) {
    map.addLayer({ id: `${L}-label`, type: "symbol", source: `${L}-labels`,
      layout: { "text-field": ["get", "name"], "text-font": ["Noto Sans Bold"], "text-max-width": 8,
        "text-size": L === "country" || L === "prov" ? 13 : L === "pc" ? 11 : 12, "text-padding": 2 },
      paint: { "text-color": "#2b2823", "text-halo-color": "rgba(255,255,255,.92)", "text-halo-width": 1.6 } });
  }
  map.addLayer({ id: "addr-dot", type: "circle", source: "addr", paint: {
    "circle-color": "#c2410c", "circle-radius": ["interpolate", ["linear"], ["zoom"], 14, 2.5, 18, 5],
    "circle-stroke-color": "#fff", "circle-stroke-width": 1.2 } });
  map.addLayer({ id: "addr-label", type: "symbol", source: "addr", minzoom: 15.5,
    layout: { "text-field": ["get", "no"], "text-font": ["Noto Sans Regular"], "text-size": 10.5,
      "text-offset": [0, 0.85], "text-anchor": "top", "text-optional": true },
    paint: { "text-color": "#7c2d12", "text-halo-color": "#fff", "text-halo-width": 1.4 } });

  wireEvents();
  while (true) {
    try {
      setLevelData("country", colorize(await getJSON(`${WORLD_SHAPES}/countries.geojson`)));
      break;
    }
    catch {
      hud("Preparing data…");
      await new Promise((r) => setTimeout(r, 15000));
    }
  }
  if (openedPlain) await startAtMyPlace();
  window.addEventListener("hashchange", route);
  route();
});

// Opening the app without a link to a place: start walking at home, or at work in working hours,
// when they're set (instead of where you last were).
async function startAtMyPlace() {
  const { getMyPlaces, startPlace } = await import("./places.js");
  const start = startPlace(getMyPlaces(user));
  if (!start) return;
  const { lon, lat } = start.place;
  $("loading").textContent = start.role === "home" ? "Heading home…" : "Heading to work…";
  $("loading").style.display = "block";
  const where = await locate(lon, lat).catch((err) => { console.warn("locate:", err); return null; });
  $("loading").textContent = "Loading…";
  if (!where) return;
  const path = "#/" + where.filter(Boolean).map(encodeURIComponent).join("/");
  history.replaceState(null, "", path);
  resume3D = { mode: "walk", travel: "walk", lon, lat, path, outward: true, greet: start.greeting };
}

// within: the bbox of the area these shapes are shown in (default: all of them together).
function setLevelData(L, collection, within = null) {
  data[L] = collection;
  map.getSource(L).setData(collection);
  map.getSource(`${L}-labels`).setData(fc(collection.features.map(largestPart)));
  map.getSource(`${L}-dots`).setData(fc(tinyDots(collection.features, within)));
}

const sideOf = ([w, s, e, n]) => Math.max(e - w, (n - s) * 1.3);
// A dot at the middle of each shape smaller than 1/60 of the area it's shown in.
function tinyDots(features, within) {
  if (!features.length) return [];
  const extent = within || features.reduce((b, f) => {
    const [w, s, e, n] = f.properties.bbox;
    return [Math.min(b[0], w), Math.min(b[1], s), Math.max(b[2], e), Math.max(b[3], n)];
  }, [Infinity, Infinity, -Infinity, -Infinity]);
  const limit = sideOf(extent) / 60;
  return features.filter((f) => f.properties.bbox && sideOf(f.properties.bbox) < limit).map((f) => {
    const ring = largestPart(f).geometry.coordinates[0];
    const xs = ring.map((c) => c[0]), ys = ring.map((c) => c[1]);
    return { type: "Feature", properties: f.properties,
      geometry: { type: "Point", coordinates: [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2] } };
  });
}

function setMode(L, mode, filter = null) {
  const vis = mode ? "visible" : "none";
  for (const kind of ["fill", "line", "label"]) map.setLayoutProperty(`${L}-${kind}`, "visibility", vis);
  map.setLayoutProperty(`${L}-dot`, "visibility", mode && mode !== "frame" ? "visible" : "none");
  if (!mode) return;
  map.setFilter(`${L}-dot`, filter);
  map.setPaintProperty(`${L}-dot`, "circle-opacity", ["case", ["boolean", ["feature-state", "hover"], false], 1, 0.9]);
  const m = MODES[mode];
  const sel = ["boolean", ["feature-state", "selected"], false];
  const hov = ["boolean", ["feature-state", "hover"], false];
  map.setPaintProperty(`${L}-fill`, "fill-opacity", ["case", sel, 0, hov, m.hover, m.base]);
  map.setPaintProperty(`${L}-line`, "line-color", ["case", sel, "#1f1d1a", m.line]);
  map.setPaintProperty(`${L}-line`, "line-width", ["case", sel, 2.2, hov, Math.max(m.width, 1) + 1, m.width]);
  map.setLayoutProperty(`${L}-label`, "visibility", mode === "frame" ? "none" : "visible");
  for (const kind of ["fill", "line", "label"]) map.setFilter(`${L}-${kind}`, filter);
}

// ---------- interaction ----------
const tip = $("tip");
function shownLevels() {
  return LEVELS.filter((L) => map.getLayoutProperty(`${L}-fill`, "visibility") !== "none").reverse();
}

function hitAt(point) {
  // Dots first (they sit on top), with a few pixels of slack so they're easy to hit on a phone.
  const levels = shownLevels();
  const box = [[point.x - 6, point.y - 6], [point.x + 6, point.y + 6]];
  const dots = map.queryRenderedFeatures(box, { layers: levels.map((L) => `${L}-dot`) });
  for (const f of [...dots, ...map.queryRenderedFeatures(point, { layers: levels.map((L) => `${L}-fill`) })]) {
    const L = f.layer.id.replace(/-(fill|dot)$/, "");
    if (path[LEVELS.indexOf(L)] === f.id) continue;      // the selected shape is a frame, not a button
    if (isEmpty(f)) continue;                             // nothing mapped inside
    return { L, f };
  }
  return null;
}

function setHover(next) {
  if (hovered && (!next || next.L !== hovered.L || next.f.id !== hovered.id)) {
    for (const source of [hovered.L, `${hovered.L}-dots`]) map.setFeatureState({ source, id: hovered.id }, { hover: false });
    hovered = null;
  }
  if (next && !hovered) {
    hovered = { L: next.L, id: next.f.id };
    for (const source of [next.L, `${next.L}-dots`]) map.setFeatureState({ source, id: next.f.id }, { hover: true });
  }
}

// Tooltip: the area's name and what it holds (only the counts each kind of area has).
function describe(L, p) {
  const n = (v, ...words) => (v ? plural(v, ...words) : "");
  const parts = {
    country: [n(p.regions, "region"), p.regions ? "" : n(p.cities, "city", "cities")],
    prov: [n(p.districts, "district"), n(p.cities, "city", "cities"), n(p.postcodes, "postal code")],
    dist: [n(p.cities, "city", "cities")],
    city: [n(p.hoods, "neighbourhood"), n(p.postcodes, "postal code")],
    hood: [n(p.postcodes, "postal code")],
    pc: [n(p.n, "address", "addresses")],
  }[L];
  return [p.name, parts.filter(Boolean).join(" · ")];
}

function showTip(e, title, meta) {
  tip.replaceChildren(Object.assign(document.createElement("b"), { textContent: title }));
  if (meta) tip.append(Object.assign(document.createElement("span"), { textContent: "  " + meta }));
  tip.style.left = `${e.point.x}px`;
  tip.style.top = `${e.point.y}px`;
  tip.style.display = "block";
}

function wireEvents() {
  map.on("mousemove", (e) => {
    const addr = map.getLayoutProperty("addr-dot", "visibility") !== "none" &&
      map.queryRenderedFeatures(e.point, { layers: ["addr-dot"] })[0];
    if (addr) {
      setHover(null);
      map.getCanvas().style.cursor = "";
      return showTip(e, addr.properties.full, "");
    }
    const hit = hitAt(e.point);
    setHover(hit);
    map.getCanvas().style.cursor = hit ? "pointer" : "";
    if (hit) showTip(e, ...describe(hit.L, hit.f.properties)); else tip.style.display = "none";
  });
  map.on("mouseout", () => { setHover(null); tip.style.display = "none"; });

  map.on("click", (e) => {
    const hit = hitAt(e.point);
    if (!hit) return;
    const { L, f } = hit, i = LEVELS.indexOf(L);
    const next = path.slice(0, i).concat(f.id);
    if (L === "country" && f.id !== CA && !f.properties.regions) next.push(WHOLE, WHOLE);   // no regions: straight to cities
    if (L === "prov" && !f.properties.districts) next.push(WHOLE);   // no districts: straight to cities
    // A Canadian town without neighbourhoods: straight to postal codes. (Elsewhere neighbourhoods
    // are looked up when the city opens.)
    if (L === "city" && path[0] === CA && !f.properties.hoods) next.push(WHOLE);
    if (L === "pc") next[4] = f.properties.hood;
    go(...next);
  });

  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    if (!$("view3d").hidden) close3DView(); else go(...parentPath());
  });
  $("back").addEventListener("click", () => go(...parentPath()));

  $("btn3d").addEventListener("click", () => open3DView());
  $("v3-close").addEventListener("click", close3DView);
}

let current3D = null;   // { area, title, addresses } for the place on screen, when it has a 3D view
let view3d = null;      // the 3D module, loaded the first time it's used
// A 3D view saved at the last log-out (or when the app was closed), reopened once on arrival.
let resume3D = user?.user_metadata?.last_3d || null;
if (resume3D) resume3D = { ...resume3D, path: savedPath(resume3D.path) };
// Walking in 3D across into a neighbouring area: the walk to carry on with there.
let crossing = null;

async function open3DView(resume = null) {
  if (!current3D) return;
  view3d ??= await import("./view3d.js");
  const save = () => saveActivity(user, location.hash || "#/", current3D?.title || $("here").textContent);
  const onCross = (nb, walkState) => { crossing = walkState; go(...nb.path); };
  // Navigation's "skip to destination" in another area: find the area there and carry on in it.
  const onJump = async (lon, lat, walkState) => {
    const where = await locate(lon, lat).catch((err) => { console.warn("locate:", err); return null; });
    if (!where) return false;
    crossing = walkState;
    go(...where);
    return true;
  };
  view3d.open3D({ ...current3D, style, resume, onChange: save, onCross, onJump });
}

// The path of the place (neighbourhood, or town) at a point: country, region, district, city and
// neighbourhood, from the same files the map uses (and live neighbourhoods outside Canada).
function contains(f, lon, lat) {
  const g = f.geometry, polys = g?.type === "Polygon" ? [g.coordinates] : g?.type === "MultiPolygon" ? g.coordinates : [];
  const inRing = (r) => {
    let inside = false;
    for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
      const [xi, yi] = r[i], [xj, yj] = r[j];
      if ((yi > lat) !== (yj > lat) && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  };
  return polys.some((p) => inRing(p[0]) && !p.slice(1).some(inRing));
}
async function locate(lon, lat) {
  const at = (fc) => fc?.features?.find((f) => contains(f, lon, lat)) || null;
  const idOf = (f) => f.properties.id ?? f.properties.code ?? f.id;
  // Neighbourhood containing the point, else the nearest one, else the whole town.
  const hoodOf = (hoods) => {
    if (!hoods?.features?.length) return WHOLE;
    const f = at(hoods) || hoods.features.reduce((best, h) => {
      const b = bboxOf(h), d = Math.hypot((b[0] + b[2]) / 2 - lon, (b[1] + b[3]) / 2 - lat);
      return !best || d < best.d ? { f: h, d } : best;
    }, null).f;
    return idOf(f);
  };
  const country = at(await getJSON(`${WORLD_SHAPES}/countries.geojson`));
  if (!country) return null;
  const cc = idOf(country);
  if (cc === CA) {
    const prov = at(await getJSON(`${SHAPES}/provinces.geojson`));
    const pid = prov && idOf(prov);
    const city = pid && at(await getJSON(`${SHAPES}/cities/${pid}.geojson`));
    if (!city) return null;
    const hoods = await getJSON(`${SHAPES}/neighbourhoods/${pid}/${idOf(city)}.geojson`).catch(() => null);
    return [cc, pid, WHOLE, idOf(city), hoodOf(hoods)];
  }
  let reg = WHOLE, dist = WHOLE, file = `${WORLD_SHAPES}/${cc}/_.geojson`;
  if (country.properties.regions) {
    const r = at(await getJSON(`${WORLD_SHAPES}/${cc}/regions.geojson`));
    if (!r) return null;
    reg = idOf(r);
    file = `${WORLD_SHAPES}/${cc}/${encodeURIComponent(reg)}.geojson`;
    if (r.properties.districts) {
      const d = at(await getJSON(`${WORLD_SHAPES}/${cc}/${encodeURIComponent(reg)}/districts.geojson`));
      if (!d) return null;
      dist = idOf(d);
      file = `${WORLD_SHAPES}/${cc}/${encodeURIComponent(reg)}/${encodeURIComponent(dist)}.geojson`;
    }
  }
  const city = at(await getJSON(file));
  if (!city) return null;
  const hoods = await (await import("./livehoods.js")).liveHoods(city, style).catch(() => []);
  return [cc, reg, dist, idOf(city), hoodOf(hoods.length >= 2 ? { features: hoods } : null)];
}

// ---------- "Share my view" ----------
// What I'm looking at: the place, the map camera and, if open, the 3D camera.
function getView() {
  const c = map.getCenter();
  const v3 = view3d && !$("view3d").hidden ? view3d.get3DState() : null;
  return { hash: location.hash || "#/", cam: { c: [c.lng, c.lat], z: map.getZoom(), b: map.getBearing(), p: map.getPitch() }, v3 };
}
// Follow someone else's view: go to their place, then match their map or 3D camera. If the place
// is still loading, the end of route() applies the rest.
let following = null;
function applyView(v) {
  following = v;
  if ((location.hash || "#/") !== v.hash) { location.hash = v.hash; return; }
  followUp();
}
function followUp() {
  const v = following;
  if (!v) return;
  if (v.v3) {
    if ($("view3d").hidden) { if (current3D) open3DView(v.v3); }
    else view3d?.follow3D(v.v3);
  } else {
    if (!$("view3d").hidden) close3DView();
    map.jumpTo({ center: v.cam.c, zoom: v.cam.z, bearing: v.cam.b, pitch: v.cam.p });
  }
}
function stopFollowing() { following = null; }
window.viewApi = { getView, applyView, stopFollowing };   // handy from the browser console (and the smoke test)
// Call `cb` whenever my view changes (map moves, a new place, or the 3D camera moving).
function onLocalChange(cb) {
  map.on("move", cb);
  addEventListener("hashchange", cb);
  const poll = setInterval(() => { if (!$("view3d").hidden) cb(); }, 200);
  return () => { map.off("move", cb); removeEventListener("hashchange", cb); clearInterval(poll); };
}

// Areas of the same level that touch this one (other neighbourhoods of the city, or other postal
// codes of the city), with the path to each, so 3D walking can carry on into them.
function neighboursOf(L, area) {
  const [w, s, e, n] = area.properties.bbox, eps = 1e-4;
  const [cc, prov, dist, city] = path;
  return data[L].features
    .filter((f) => {
      const [a, b, c, d] = f.properties.bbox;
      return f !== area && a <= e + eps && c >= w - eps && b <= n + eps && d >= s - eps;
    })
    .map((f) => ({ geometry: f.geometry, title: L === "pc" ? f.properties.id : f.properties.name,
      path: L === "pc" ? [cc, prov, dist, city, f.properties.hood, f.properties.id] : [cc, prov, dist, city, f.properties.id] }));
}
async function close3DView() {
  if ($("view3d").hidden) return;
  (await import("./view3d.js")).close3D();
}

// One level up, skipping the invisible "whole city" step.
function parentPath() {
  // Skipped steps ("_": no regions, no districts, no neighbourhoods) have no screen of their own,
  // and the step above one forwards straight back down; so go up past them and one more.
  const p = path.filter(Boolean);
  let last;
  do last = p.pop(); while (last === WHOLE);
  return p;
}

// ---------- routing ----------
function go(...parts) {
  const h = "#/" + parts.filter(Boolean).map(encodeURIComponent).join("/");
  if (location.hash === h) route(); else location.hash = h;
}

let routeToken = 0;
async function route() {
  const token = ++routeToken;
  // Moving to another place (e.g. the phone's back button) leaves the 3D view, unless it's the
  // walker stepping into the next area.
  if (!crossing) close3DView();
  const parts = location.hash.replace(/^#\/?/, "").split("/").filter(Boolean).map(decodeURIComponent);
  const [cc, prov, dist, city, hood, pc] = [0, 1, 2, 3, 4, 5].map((i) => parts[i] || null);
  const inCanada = cc === CA;
  // Replace (not add) the history entry when skipping a step that has no screen of its own,
  // so the phone's back button doesn't land on it again.
  const skipTo = (...p) => {
    history.replaceState(null, "", "#/" + p.map(encodeURIComponent).join("/"));
    return route();
  };
  $("loading").style.display = "block";
  try {
    const countryF = cc && find("country", cc);
    if (cc && !countryF) throw new Error("no country");
    if (cc && !prov && !inCanada && !countryF.properties.regions) return skipTo(cc, WHOLE, WHOLE);

    // A country's regions: Canada's provinces, or the world regions.
    let provs = EMPTY;
    if (cc && countryF.properties.regions) {
      provs = colorize(await getJSON(inCanada ? `${SHAPES}/provinces.geojson` : `${WORLD_SHAPES}/${cc}/regions.geojson`));
      for (const f of provs.features) f.properties.id ??= f.properties.code;  // older files only had "code"
    }
    const provF = prov && prov !== WHOLE ? provs.features.find((f) => f.properties.id === prov) : null;
    if (prov && prov !== WHOLE && !provF) throw new Error("no region");

    // A sparse region's districts; other regions (and Canada) skip this step ("_").
    const hasDistricts = !!provF?.properties.districts;
    if (prov && !dist && !hasDistricts) return skipTo(cc, prov, WHOLE);
    if (prov && dist === WHOLE && hasDistricts) return skipTo(cc, prov);   // e.g. a place saved before districts
    let dists = EMPTY;
    if (hasDistricts) dists = colorize(await getJSON(`${WORLD_SHAPES}/${cc}/${encodeURIComponent(prov)}/districts.geojson`));
    const distF = dist && dist !== WHOLE ? dists.features.find((f) => f.properties.id === dist) : null;
    if (dist && dist !== WHOLE && !distF) throw new Error("no district");

    let cities = EMPTY, cityData = null;
    if (dist) {
      cities = colorize(await getJSON(inCanada ? `${SHAPES}/cities/${prov}.geojson`
        : distF ? `${WORLD_SHAPES}/${cc}/${encodeURIComponent(prov)}/${encodeURIComponent(dist)}.geojson`
        : `${WORLD_SHAPES}/${cc}/${encodeURIComponent(prov)}.geojson`));
    }
    const cityF = city && cities.features.find((f) => f.id === city || f.properties.id === city);
    if (city && !cityF) throw new Error("no city");
    if (city && inCanada) {
      const [hoods, postcodes] = await Promise.all([
        getJSON(`${SHAPES}/neighbourhoods/${prov}/${city}.geojson`),
        getJSON(`${SHAPES}/postcodes/${prov}/${city}.geojson`)]);
      cityData = { hoods, postcodes };
    } else if (city) {
      // Outside Canada, neighbourhoods come live from OpenStreetMap; no postal codes.
      hud(cityF.properties.name);
      $("loading").textContent = "Finding neighbourhoods…";
      const hoods = await (await import("./livehoods.js")).liveHoods(cityF, style).catch((err) => {
        console.warn("Couldn't load neighbourhoods:", err);
        return [];
      });
      cityF.properties.hoods = hoods.length >= 2 ? hoods.length : 0;
      cityData = { hoods: fc(hoods.length >= 2 ? hoods : []), postcodes: EMPTY };
    }
    if (city && !hood && !cityF.properties.hoods) return skipTo(cc, prov, dist, city, WHOLE);
    if (token !== routeToken) return;

    path = [cc, prov, dist, city, hood, pc];
    tip.style.display = "none";
    setHover(null);

    // Data for every level along the path.
    const hoodF0 = cityData && hood && hood !== WHOLE ? cityData.hoods.features.find((f) => f.properties.id === hood) : null;
    setLevelData("prov", provs, countryF?.properties.bbox);
    setLevelData("dist", dists, provF?.properties.bbox);
    setLevelData("city", cities, (distF || provF || countryF)?.properties.bbox);
    setLevelData("hood", cityData && hood !== WHOLE ? colorize(cityData.hoods) : EMPTY, cityF?.properties.bbox);
    setLevelData("pc", cityData ? colorize(cityData.postcodes) : EMPTY, (hoodF0 || cityF)?.properties.bbox);

    // Show only the selected area (outline) and the parts it is made of; clear everything else.
    // Inside a neighbourhood (or a town without neighbourhoods) the street map appears, masked to it.
    const visible = LEVELS.filter((L) => (L !== "hood" || (city && hood !== WHOLE)) && (L !== "prov" || prov !== WHOLE)
      && (L !== "dist" || (prov && dist !== WHOLE)));
    const sel = visible.map((L) => path[LEVELS.indexOf(L)]);
    const depth = sel.filter(Boolean).length;
    const onMap = !!hood;
    for (const L of LEVELS) {
      const i = visible.indexOf(L);
      let mode = null, filter = null;
      if (i === depth) {
        mode = onMap ? "overlay" : "active";
        if (L === "pc") filter = ["==", ["get", "hood"], hood];
      } else if (i >= 0 && i === depth - 1 && sel[i] !== WHOLE) {
        mode = "frame";
        filter = ["==", ["get", "id"], sel[i]];
      }
      setMode(L, mode, filter);
    }
    for (const L of LEVELS) {
      map.removeFeatureState({ source: L });
      const id = path[LEVELS.indexOf(L)];
      if (id && id !== WHOLE) map.setFeatureState({ source: L, id }, { selected: true });
    }

    // Addresses for a selected postal code.
    let pts = [];
    if (pc) {
      const rec = (await getJSON(`data/addr/${pc.slice(0, 3)}.json`).catch(() => ({})))[pc];
      pts = rec?.pts || [];
    }
    const cityName = cityF?.properties.name || "";
    map.getSource("addr").setData(fc(pts.map(([lon, lat, no, street]) => ({
      type: "Feature", geometry: { type: "Point", coordinates: [lon, lat] },
      properties: { no, full: `${[no, street].filter(Boolean).join(" ") || "Address"}, ${cityName} ${pc}` } }))));
    setBasemap(onMap);
    const area = onMap ? (pc ? find("pc", pc) : hood !== WHOLE ? find("hood", hood) : cityF) : null;
    setMask(area);
    map.setLayoutProperty("addr-dot", "visibility", pc ? "visible" : "none");
    map.setLayoutProperty("addr-label", "visibility", pc ? "visible" : "none");

    const hoodF = hood && hood !== WHOLE ? find("hood", hood) : null;
    const name = pc || hoodF?.properties.name || cityF?.properties.name || distF?.properties.name || provF?.properties.name
      || countryF?.properties.name || "World";
    hud(name);
    saveActivity(user, location.hash || "#/", name);
    // 3D view: offered for a neighbourhood (or a town without neighbourhoods) and a postal code.
    const level = pc ? "pc" : hood !== WHOLE ? "hood" : null;   // a whole town: its edge is the city's
    current3D = area ? { area, title: name, city: cityF?.properties.name || "", country: cc, addresses: pts, neighbours: level ? neighboursOf(level, area) : [] } : null;
    $("btn3d").hidden = !current3D;
    if (crossing) {
      const r = crossing;
      crossing = null;
      if (current3D) open3DView(r); else close3DView();
    } else if (resume3D) {
      const r = resume3D;
      resume3D = null;
      if (r.path === (location.hash || "#/") && current3D) open3DView(r);
    }
    const target = pc ? find("pc", pc) : hood && hood !== WHOLE ? find("hood", hood) : cityF || distF || provF || countryF;
    if (target) map.fitBounds(bboxOf(target), { padding: padding(innerWidth < 600 ? 0 : 30), maxZoom: 17.5, duration: 900 });
    else map.fitBounds(WORLD, { padding: padding(), duration: 900 });
    if (following) followUp();   // following someone's view: match their camera here
  } catch (err) {
    console.error(err);
    if (crossing) { crossing = null; close3DView(); }
    path = [null, null, null, null, null, null];
    hud("Not found");
    $("back").hidden = false;   // goes back to the world
  } finally {
    if (token === routeToken) {
      $("loading").style.display = "none";
      $("loading").textContent = "Loading…";
    }
  }
}

function find(L, id) { return data[L].features.find((f) => f.properties.id === id) || null; }

// Where to zoom for a shape. Canada leaves out the far Arctic; a country that crosses the
// date line (its box would span the whole world) is framed on its biggest piece.
function bboxOf(f) {
  let [w, s, e, n] = f.properties.bbox;
  if (f.properties.id === CA) n = Math.min(n, 70);
  if (e - w > 180) {
    const ring = largestPart(f).geometry.coordinates[0];
    [w, e] = [Math.min(...ring.map((c) => c[0])), Math.max(...ring.map((c) => c[0]))];
    [s, n] = [Math.min(...ring.map((c) => c[1])), Math.max(...ring.map((c) => c[1]))];
  }
  return [[w, s], [e, n]];
}

// ---------- HUD ----------
// The top box shows only the current area's name, with a back button below world level.
function hud(title) {
  $("here").textContent = title;
  $("back").hidden = !path.some(Boolean);
}
