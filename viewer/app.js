import * as maplibregl from "./lib/maplibre-gl.mjs";
import { buildStyle } from "./style.js";
import { requireUser, logOut, saveActivity, setExtraState } from "./auth.js";

// Accounts: signed-out visitors go to the login page; a returning user with no place in the
// address continues where they left off.
const user = await requireUser();
if (user) {
  const last = user.user_metadata?.last_path;
  if (!location.hash && last && last.startsWith("#/")) history.replaceState(null, "", last);
  document.getElementById("account").hidden = false;
  document.getElementById("account").title = `Signed in as ${user.email}`;
  // Log out from the map or from either 3D mode, saving where the user is first.
  const doLogOut = () => logOut(user, location.hash || "#/", document.getElementById("here").textContent);
  document.getElementById("account").addEventListener("click", doLogOut);
  document.getElementById("v3-logout").hidden = false;
  document.getElementById("v3-logout").addEventListener("click", doLogOut);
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
const WHOLE = "_";              // neighbourhood id for "the whole city" (no neighbourhoods mapped)
const CANADA = [[-141, 41.6], [-52.6, 70]];
const PALETTE = ["#e8a87c", "#9cc5a1", "#a9b8e0", "#e6c36a", "#d79fc2", "#8fc9c9", "#c9b38f",
  "#b7a6db", "#e59a9a", "#a7c97f", "#9fb4c7", "#e2b28b", "#c4a5a5", "#9ed0b8"];

// The four clickable levels, from coarsest to finest.
const LEVELS = ["prov", "city", "hood", "pc"];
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

// ---------- data ----------
const cache = new Map();
async function getJSON(url) {
  if (!cache.has(url)) {
    cache.set(url, fetch(url).then((r) => {
      if (!r.ok) throw new Error(`${url}: ${r.status}`);
      return r.json();
    }));
  }
  try { return await cache.get(url); } catch (e) { cache.delete(url); throw e; }
}
const fc = (features) => ({ type: "FeatureCollection", features });
const EMPTY = fc([]);

function colorize(collection) {
  collection.features.forEach((f, i) => { f.properties.color = PALETTE[i % PALETTE.length]; });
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
  container: "map", style, bounds: CANADA, fitBoundsOptions: { padding: 30 },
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
map.addControl(new maplibregl.NavigationControl({ visualizePitch: false }), "top-right");
map.addControl(new maplibregl.ScaleControl({ unit: "metric" }), "bottom-left");

let path = [null, null, null, null];   // selected id per level
let data = { prov: EMPTY };            // FeatureCollection currently shown per level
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
  map.addSource("canada", { type: "geojson", data: EMPTY,
    attribution: '<a href="https://www.openstreetmap.org/copyright" target="_blank">© OpenStreetMap contributors</a>' });
  map.addLayer({ id: "canada-fill", type: "fill", source: "canada", paint: { "fill-color": "#e7e2d8" } });
  map.addLayer({ id: "canada-line", type: "line", source: "canada",
    paint: { "line-color": "#9b9184", "line-width": 1.2 } });
  setBasemap(false);
  setMask(null);
  getJSON(`${SHAPES}/canada.geojson`).then((d) => map.getSource("canada").setData(d)).catch(() => {});

  for (const L of LEVELS) {
    map.addSource(L, { type: "geojson", data: EMPTY, promoteId: "id" });
    map.addSource(`${L}-labels`, { type: "geojson", data: EMPTY });
  }
  map.addSource("addr", { type: "geojson", data: EMPTY });

  for (const L of LEVELS) {
    map.addLayer({ id: `${L}-fill`, type: "fill", source: L, paint: { "fill-color": ["get", "color"] } });
    map.addLayer({ id: `${L}-line`, type: "line", source: L, layout: { "line-join": "miter" } });
  }
  for (const L of LEVELS) {
    map.addLayer({ id: `${L}-label`, type: "symbol", source: `${L}-labels`,
      layout: { "text-field": ["get", "name"], "text-font": ["Noto Sans Bold"], "text-max-width": 8,
        "text-size": L === "prov" ? 13 : L === "pc" ? 11 : 12, "text-padding": 2 },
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
      const provs = colorize(await getJSON(`${SHAPES}/provinces.geojson`));
      for (const f of provs.features) f.properties.id ??= f.properties.code;  // older files only had "code"
      setLevelData("prov", provs);
      break;
    }
    catch {
      hud("Preparing data…");
      await new Promise((r) => setTimeout(r, 15000));
    }
  }
  window.addEventListener("hashchange", route);
  route();
});

function setLevelData(L, collection) {
  data[L] = collection;
  map.getSource(L).setData(collection);
  map.getSource(`${L}-labels`).setData(fc(collection.features.map(largestPart)));
}

function setMode(L, mode, filter = null) {
  const vis = mode ? "visible" : "none";
  for (const kind of ["fill", "line", "label"]) map.setLayoutProperty(`${L}-${kind}`, "visibility", vis);
  if (!mode) return;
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
  const layers = shownLevels().map((L) => `${L}-fill`);
  for (const f of map.queryRenderedFeatures(point, { layers })) {
    const L = f.layer.id.replace("-fill", "");
    if (path[LEVELS.indexOf(L)] === f.id) continue;      // the selected shape is a frame, not a button
    return { L, f };
  }
  return null;
}

function setHover(next) {
  if (hovered && (!next || next.L !== hovered.L || next.f.id !== hovered.id)) {
    map.setFeatureState({ source: hovered.L, id: hovered.id }, { hover: false });
    hovered = null;
  }
  if (next && !hovered) {
    hovered = { L: next.L, id: next.f.id };
    map.setFeatureState({ source: next.L, id: next.f.id }, { hover: true });
  }
}

function describe(L, p) {
  if (L === "prov") return [p.name, p.postcodes ? `${plural(p.cities, "city", "cities")} · ${plural(p.postcodes, "postal code")}` : ""];
  if (L === "city") return [p.name, [p.hoods ? plural(p.hoods, "neighbourhood") : "", plural(p.postcodes, "postal code")].filter(Boolean).join(" · ")];
  if (L === "hood") return [p.name, plural(p.postcodes, "postal code")];
  return [p.name, plural(p.n, "address", "addresses")];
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
    if (L === "city" && !f.properties.hoods) next.push(WHOLE);  // no neighbourhoods: straight to postal codes
    if (L === "pc") next[2] = f.properties.hood;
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
// Walking in 3D across into a neighbouring area: the walk to carry on with there.
let crossing = null;

async function open3DView(resume = null) {
  if (!current3D) return;
  view3d ??= await import("./view3d.js");
  const save = () => saveActivity(user, location.hash || "#/", current3D?.title || $("here").textContent);
  const onCross = (nb, walkState) => { crossing = walkState; go(...nb.path); };
  view3d.open3D({ ...current3D, style, resume, onChange: save, onCross });
}

// Areas of the same level that touch this one (other neighbourhoods of the city, or other postal
// codes of the city), with the path to each, so 3D walking can carry on into them.
function neighboursOf(L, area) {
  const [w, s, e, n] = area.properties.bbox, eps = 1e-4;
  const [prov, city] = path;
  return data[L].features
    .filter((f) => {
      const [a, b, c, d] = f.properties.bbox;
      return f !== area && a <= e + eps && c >= w - eps && b <= n + eps && d >= s - eps;
    })
    .map((f) => ({ geometry: f.geometry, title: L === "pc" ? f.properties.id : f.properties.name,
      path: L === "pc" ? [prov, city, f.properties.hood, f.properties.id] : [prov, city, f.properties.id] }));
}
async function close3DView() {
  if ($("view3d").hidden) return;
  (await import("./view3d.js")).close3D();
}

// One level up, skipping the invisible "whole city" step.
function parentPath() {
  const p = path.filter(Boolean);
  // A town without neighbourhoods has no screen of its own between the province and its
  // postal codes ("_"), so leaving that screen goes straight up to the province.
  if (p.pop() === WHOLE) p.pop();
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
  const [prov, city, hood, pc] = [0, 1, 2, 3].map((i) => parts[i] || null);
  $("loading").style.display = "block";
  try {
    const provF = prov && find("prov", prov);
    if (prov && !provF) throw new Error("no province");

    let cities = EMPTY, cityData = null, citiesPending = false;
    if (prov) {
      try { cities = colorize(await getJSON(`${SHAPES}/cities/${prov}.geojson`)); }
      catch {
        // City shapes not extracted yet: show the province anyway and look again shortly.
        if (city) return go(prov);
        citiesPending = true;
        setTimeout(() => { if (token === routeToken) route(); }, 15000);
      }
    }
    const cityF = city && cities.features.find((f) => f.id === city || f.properties.id === city);
    if (city && !cityF) throw new Error("no city");
    if (city) {
      const [hoods, postcodes] = await Promise.all([
        getJSON(`${SHAPES}/neighbourhoods/${prov}/${city}.geojson`),
        getJSON(`${SHAPES}/postcodes/${prov}/${city}.geojson`)]);
      cityData = { hoods, postcodes };
    }
    if (city && !hood && !cityF.properties.hoods) {
      // Replace (not add) the history entry, so the phone's back button doesn't land here again.
      history.replaceState(null, "", "#/" + [prov, city, WHOLE].map(encodeURIComponent).join("/"));
      return route();
    }
    if (token !== routeToken) return;

    path = [prov, city, hood, pc];
    tip.style.display = "none";
    setHover(null);

    // Data for every level along the path.
    setLevelData("city", cities);
    setLevelData("hood", cityData && hood !== WHOLE ? colorize(cityData.hoods) : EMPTY);
    setLevelData("pc", cityData ? colorize(cityData.postcodes) : EMPTY);

    // Show only the selected area (outline) and the parts it is made of; clear everything else.
    // Inside a neighbourhood (or a town without neighbourhoods) the street map appears, masked to it.
    const visible = LEVELS.filter((L) => L !== "hood" || (city && hood !== WHOLE));
    const sel = visible.map((L) => path[LEVELS.indexOf(L)]);
    const depth = sel.filter(Boolean).length;
    const onMap = !!hood;
    for (const L of LEVELS) {
      const i = visible.indexOf(L);
      let mode = null, filter = null;
      if (i === depth) {
        mode = onMap ? "overlay" : "active";
        if (L === "pc") filter = ["==", ["get", "hood"], hood];
      } else if (i === depth - 1 && sel[i] !== WHOLE) {
        mode = "frame";
        filter = ["==", ["get", "id"], sel[i]];
      }
      setMode(L, mode, filter);
    }
    for (const id of ["canada-fill", "canada-line"]) map.setLayoutProperty(id, "visibility", depth === 0 ? "visible" : "none");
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
    const name = pc || hoodF?.properties.name || cityF?.properties.name || provF?.properties.name || "Canada";
    hud(name);
    saveActivity(user, location.hash || "#/", name);
    // 3D view: offered for a neighbourhood (or a town without neighbourhoods) and a postal code.
    const level = pc ? "pc" : hood !== WHOLE ? "hood" : null;   // a whole town: its edge is the city's
    current3D = area ? { area, title: name, addresses: pts, neighbours: level ? neighboursOf(level, area) : [] } : null;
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
    const target = pc ? find("pc", pc) : hood && hood !== WHOLE ? find("hood", hood) : cityF || provF;
    if (target) map.fitBounds(bboxOf(target, !city), { padding: padding(innerWidth < 600 ? 0 : 30), maxZoom: 17.5, duration: 900 });
    else map.fitBounds(CANADA, { padding: padding(), duration: 900 });
  } catch (err) {
    console.error(err);
    if (crossing) { crossing = null; close3DView(); }
    path = [null, null, null, null];
    hud("Not found");
    $("back").hidden = false;   // goes back to Canada
  } finally {
    if (token === routeToken) $("loading").style.display = "none";
  }
}

function find(L, id) { return data[L].features.find((f) => f.properties.id === id) || null; }

function bboxOf(f, clampToCanada) {
  let [w, s, e, n] = f.properties.bbox;
  if (clampToCanada) { w = Math.max(w, -141); s = Math.max(s, 41.6); e = Math.min(e, -52.6); n = Math.min(n, 80); }
  return [[w, s], [e, n]];
}

// ---------- HUD ----------
// The top box shows only the current area's name, with a back button below Canada level.
function hud(title) {
  $("here").textContent = title;
  $("back").hidden = !path.some(Boolean);
}
