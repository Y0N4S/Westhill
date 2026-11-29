// 3D view of one area (a neighbourhood or postal code): the street map of that area is
// rendered off-screen and laid on the floor, cut to the area's shape, and the area's
// buildings are extruded from the same map data. Neighbouring areas show as plain ground; walking
// onto one loads that area in turn.
// Two ways to look around: an overview (drag / turn / zoom) and a first-person walk.
import * as THREE from "three";
import { MapControls } from "./lib/three/MapControls.js";
import { buildInfrastructure, deckHeightsAt, overGround, ROAD_CLASSES, nightGlow } from "./infra3d.js";
import { loadTerrain } from "./terrain.js";
import { buildNature, greenKind, biomeOf } from "./nature3d.js";
import { regionOf, classifyWay } from "./classify3d.js";
import { makeVehicles } from "./vehicles3d.js";
import { findPlaces, planRoute, progress, fmtDist, fmtTime } from "./nav3d.js";
import { getMyPlaces } from "./places.js";
import { buildingMaterial, buildingBuilder, generateBuilding, ringArea, NIGHT } from "./buildings3d.js";
import { makeSky } from "./sky3d.js";
import * as maplibregl from "./lib/maplibre-gl.mjs";

const R = 6378137;                 // Web Mercator earth radius (metres)
const TEX_MAX = 2048;              // floor texture size (longest side, pixels)
const MAX_BUILDINGS = 20000;
const EYE = 1.7;                   // first-person eye height (metres)
const SKY = "#dde7ef";             // background colour (also the neighbouring ground's)
const WALK = 1.6, RUN = 6;         // metres per second
// Ways of getting about in first person: eye height (m), speeds (m/s; fast with Shift or a long
// push of the thumb stick), how far to keep from walls (m) and field of view. Driving keeps to
// drivable roads and steers like a car.
const TRAVEL = {
  walk:  { label: "walking", stop: "Stop walking", eye: EYE, speed: WALK, fast: RUN, body: 0.45, fov: 70, dist: 3.6, height: 1.5 },
  // Bike and car are seen from behind (third person). wheelbase (m), steer (most front-wheel angle,
  // radians, at a standstill), power and brake (m/s²), reverse (top speed backwards), drag (air),
  // roll (rolling resistance, m/s²), camera distance and height behind.
  bike:  { label: "cycling", stop: "Stop cycling", eye: 1.55, speed: 6, fast: 10, body: 0.5, fov: 60,
    wheelbase: 1.05, steer: 0.6, power: 2.4, brake: 5.5, reverse: 1.2, drag: 0.012, roll: 0.25, dist: 4.5, height: 1.4 },
  drive: { label: "driving", stop: "Stop driving", eye: 1.2, speed: 14, fast: 25, body: 1.0, fov: 60,
    wheelbase: 2.7, steer: 0.55, power: 4.5, brake: 9, reverse: 5, drag: 0.0028, roll: 0.45, dist: 8, height: 2.2 },
};
const $ = (id) => document.getElementById(id);

// ---------- control settings (the gear button; saved in this browser) ----------
const kmh = (ms) => `${Math.round(ms * 3.6)} km/h`;
const SETTINGS = [
  { key: "look", label: "Mouse look sensitivity", min: 0.2, max: 3, step: 0.1, def: 1, show: (x) => `${x.toFixed(1)}×` },
  { key: "touchLook", label: "Touch look sensitivity", min: 0.2, max: 3, step: 0.1, def: 1, show: (x) => `${x.toFixed(1)}×` },
  { key: "invertY", label: "Invert up and down when looking", toggle: true, def: false },
  { key: "walk", label: "Walking speed", min: 0.5, max: 2.5, step: 0.1, def: 1, show: (x) => `${kmh(WALK * x)} (run ${kmh(RUN * x)})` },
  { key: "bike", label: "Cycling top speed", min: 0.5, max: 2, step: 0.1, def: 1, show: (x) => `${kmh(6 * x)} (Shift ${kmh(10 * x)})` },
  { key: "drive", label: "Driving top speed", min: 0.4, max: 2.5, step: 0.1, def: 1, show: (x) => `${kmh(14 * x)} (Shift ${kmh(25 * x)})` },
  { key: "steer", label: "Steering sensitivity (bike and car)", min: 0.4, max: 2, step: 0.1, def: 1, show: (x) => `${x.toFixed(1)}×` },
  { key: "bounce", label: "Collision bounce (bike and car)", min: 0, max: 0.8, step: 0.05, def: 0.25,
    show: (x) => (x < 0.05 ? "stop dead" : x < 0.2 ? "soft" : x < 0.45 ? "normal" : "bouncy") },
  { key: "camDist", label: "Camera distance (bike and car)", min: 0.5, max: 2.5, step: 0.1, def: 1, show: (x) => `${x.toFixed(1)}×` },
  { key: "camSmooth", label: "Camera follow", min: 0.3, max: 2, step: 0.1, def: 1, show: (x) => (x < 0.8 ? "loose" : x > 1.3 ? "tight" : "normal") },
  { key: "fov", label: "Field of view (walking)", min: 50, max: 100, step: 1, def: 70, show: (x) => `${x}°` },
  { key: "minimap", label: "Show the minimap", toggle: true, def: true },
  { key: "clock", label: "Time of day", min: -0.5, max: 24, step: 0.25, def: -0.5,
    show: (x) => (x < 0 ? "live (the real sun)" : `${String(Math.floor(x) % 24).padStart(2, "0")}:${String(Math.round((x % 1) * 60)).padStart(2, "0")}`) },
];
const settings = Object.fromEntries(SETTINGS.map((d) => [d.key, d.def]));
try { Object.assign(settings, JSON.parse(localStorage.getItem("v3-settings") || "{}")); } catch { /* defaults */ }
const saveSettings = () => { try { localStorage.setItem("v3-settings", JSON.stringify(settings)); } catch { /* private mode */ } };
// First or third person, per way of travel (the eye button, or V), kept in this browser.
const views = { walk: "first", bike: "third", drive: "third" };
try { Object.assign(views, JSON.parse(localStorage.getItem("v3-views") || "{}")); } catch { /* defaults */ }
const saveViews = () => { try { localStorage.setItem("v3-views", JSON.stringify(views)); } catch { /* private mode */ } };

// A way of travel with the speed, steering and camera settings applied.
function tuned(mode) {
  const T = TRAVEL[mode], k = settings[mode] ?? 1;
  return { ...T, speed: T.speed * k, fast: T.fast * k, power: (T.power ?? 0) * Math.sqrt(k), steer: (T.steer ?? 0) * settings.steer,
    dist: (T.dist ?? 0) * settings.camDist, fov: views[mode] === "first" ? (mode === "walk" ? settings.fov : 75) : 60 };
}

let active = null;     // { dispose, walk, ... } while the 3D view is open
let loadToken = null;  // the area being built; a newer open3D() or close3D() cancels it
let jumpTo = null;     // (lon, lat, walkState) => opens the area there (the app finds it); for skipping
// Navigation in progress (kept while walking on into other areas):
// { dest: { name, lon, lat }, route, travel, along, planning, plannedAt, arrived }
let nav = null;

// Keyboard / touch input, kept outside the walker so it carries over when walking into the next area.
const input = {
  keys: new Set(),
  stick: { id: null, x0: 0, y0: 0, dx: 0, dy: 0 },
  look: { id: null, x: 0, y: 0 },
  mouse: { down: false, x: 0, y: 0 },
};
function resetInput() {
  input.keys.clear();
  input.stick.id = input.look.id = null;
  input.stick.dx = input.stick.dy = 0;
  input.mouse.down = false;
  $("v3-stick").hidden = true;
}

// resume: a saved state from get3DState() to restore (e.g. after logging back in), or, with
//   seamless: true, a walk carried over from the neighbouring area (lon/lat instead of x/y).
// neighbours: [{ geometry, title, path }] areas sharing a boundary that the walker can step into.
// onChange: called when the view's mode changes, so the caller can save it.
// onCross(neighbour, walkState): the walker stepped into a neighbour.
export async function open3D({ area, title, city = "", style, country = null, addresses = [], neighbours = [], resume = null,
  onChange = () => {}, onCross = () => {}, onJump = null }) {
  jumpTo = onJump;
  const token = {};
  // Walking on from the area next door: keep the current scene on screen while the next one builds.
  const seamless = !!(resume?.seamless && active?.walk?.on);
  if (seamless) {
    $("v3-status").textContent = `Walking into ${title}…`;
    $("v3-status").hidden = false;
  } else {
    close3D();
    $("v3-title").textContent = title;
    $("v3-city").textContent = city && city !== title ? city : "";
    $("v3-status").textContent = "Building 3D view…";
    $("v3-status").hidden = false;
    $("v3-hint").hidden = true;
    $("v3-walk").hidden = true; $("v3-modes").hidden = true; if (!nav) $("v3-where").hidden = true;
    $("v3-canvas").style.visibility = "hidden";   // never show the previous area while this one builds
    $("view3d").hidden = false;
    active = { dispose() {} };
  }
  loadToken = token;

  try {
    // The area's map and the real ground elevation around it (half the area's size beyond each side,
    // for the neighbouring ground), loaded together.
    const [w, s, e, n] = area.properties.bbox, mx = (e - w) / 2, my = (n - s) / 2;
    const [{ canvas: mapImage, bounds, buildings, roads, water, green, landuse, pois }, terrain] = await Promise.all([
      renderArea(area, style), loadTerrain([w - mx, s - my, e + mx, n + my])]);
    if (loadToken !== token || !active) return;               // closed or replaced while loading
    if (seamless) active.dispose(true);                       // keep pointer lock and held keys
    active = { dispose() {} };
    $("v3-title").textContent = title;
    $("v3-city").textContent = city && city !== title ? city : "";   // the city, always shown in 3D
    homeNames = { title, city };
    await buildScene({ area, mapImage, bounds, buildings, roads, water, green, landuse, pois, terrain, addresses, neighbours, onChange, onCross, country, style });
    $("v3-status").hidden = true;
    $("v3-walk").hidden = false; $("v3-modes").hidden = false; $("v3-where").hidden = !!nav;
    if (resume?.mode === "walk") {
      const at = resume.lon != null ? { ...resume, ...xyOf(active.project([resume.lon, resume.lat])) } : resume;
      active.walk.enter(at);
      if (seamless) hint(title, 2500);
      else if (resume.greet) hint(resume.greet, 7000);
    } else if (resume?.mode === "overview") active.setOverview(resume);
    else hint("Drag to move · two fingers or right-drag to turn · pinch or scroll to zoom");
    onChange();
  } catch (err) {
    console.error(err);
    if (seamless && active?.walk) {
      active.walk.unfreeze();
      hint(`Couldn't load ${title}.`, 4000);
      $("v3-status").hidden = true;
    } else $("v3-status").textContent = "Couldn't build the 3D view for this area.";
  }
}
const xyOf = ([x, y]) => ({ x, y });

export function close3D() {
  loadToken = null;
  endNav();
  if (!active) return;
  active.dispose();
  resetInput();
  active = null;
  $("v3-canvas").style.visibility = "hidden";
  $("v3-walk").hidden = true; $("v3-modes").hidden = true; if (!nav) $("v3-where").hidden = true;
  $("v3-stick").hidden = true;
  $("v3-mini").hidden = true;
  $("view3d").hidden = true;
}

// Follow someone else's view ("Share my view"): move to their camera. Returns false if no 3D
// view is open here yet (the caller opens one first).
export function follow3D(state) {
  if (!active?.walk || !state) return false;
  if (state.mode === "walk") {
    if (!active.walk.on) active.walk.enter(state);
    else active.walk.teleport(state);
  } else if (state.mode === "overview") {
    if (active.walk.on) active.walk.exit();
    active.setOverview(state);
  }
  return true;
}

// The current 3D state, for saving: null when no 3D view is open.
export function get3DState() {
  if (!active?.walk) return null;
  return active.walk.on ? active.walk.state() : active.overviewState();
}

let hintTimer = 0;
function hint(text, ms = 6000) {
  $("v3-hint").textContent = text;
  $("v3-hint").hidden = false;
  clearTimeout(hintTimer);
  hintTimer = setTimeout(() => { $("v3-hint").hidden = true; }, ms);
}

// Esc while walking stops walking (instead of closing the 3D view).
addEventListener("keydown", (e) => {
  if (e.key === "Escape" && active?.walk?.on) {
    e.stopImmediatePropagation();
    active.walk.exit();
  }
}, true);

// ---------- projection: lon/lat -> local metres (x east, y north) around the area ----------
const mercX = (lon) => R * lon * Math.PI / 180;
const mercY = (lat) => R * Math.log(Math.tan(Math.PI / 4 + lat * Math.PI / 360));

function makeProjection(area) {
  const [w, s, e, n] = area.properties.bbox;
  const cx = mercX((w + e) / 2), cy = mercY((s + n) / 2);
  const k = Math.cos(((s + n) / 2) * Math.PI / 180);  // Mercator metres -> ground metres
  const project = ([lon, lat]) => [(mercX(lon) - cx) * k, (mercY(lat) - cy) * k];
  project.inverse = ([x, y]) => [((x / k + cx) / R) * 180 / Math.PI,
    (2 * Math.atan(Math.exp((y / k + cy) / R)) - Math.PI / 2) * 180 / Math.PI];
  return project;
}

const polygonsOf = (g) => (g.type === "Polygon" ? [g.coordinates] : g.type === "MultiPolygon" ? g.coordinates : []);

// A flat band along a line (local metres), at heights from hAt.
function routeBand(pts, width, hAt) {
  const pos = [], half = width / 2;
  for (let i = 1; i < pts.length; i++) {
    const [ax, ay] = pts[i - 1], [bx, by] = pts[i], l = Math.hypot(bx - ax, by - ay) || 1;
    const nx = -(by - ay) / l * half, ny = (bx - ax) / l * half, ha = hAt(pts[i - 1]), hb = hAt(pts[i]);
    pos.push(ax + nx, ha, -(ay + ny), ax - nx, ha, -(ay - ny), bx + nx, hb, -(by + ny),
      bx + nx, hb, -(by + ny), ax - nx, ha, -(ay - ny), bx - nx, hb, -(by - ny));
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  return g;
}
function ringDist([x, y], ring) {
  let best = Infinity;
  for (let i = 1; i < ring.length; i++) {
    const [ax, ay] = ring[i - 1], [bx, by] = ring[i];
    const vx = bx - ax, vy = by - ay, l2 = vx * vx + vy * vy || 1;
    const t = Math.max(0, Math.min(1, ((x - ax) * vx + (y - ay) * vy) / l2));
    best = Math.min(best, Math.hypot(ax + t * vx - x, ay + t * vy - y));
  }
  return best;
}
function ringBox(ring) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of ring) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
  return [x0, y0, x1, y1];
}
function insideRing([x, y], ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
function insideArea(pt, polys) {
  return polys.some((p) => insideRing(pt, p[0]) && !p.slice(1).some((hole) => insideRing(pt, hole)));
}

// ---------- step 1: draw the area's street map off-screen and collect its buildings ----------
async function renderArea(area, style) {
  const [w, s, e, n] = area.properties.bbox;
  const spanX = mercX(e) - mercX(w), spanY = mercY(n) - mercY(s);
  const width = spanX >= spanY ? TEX_MAX : Math.max(256, Math.round(TEX_MAX * spanX / spanY));
  const height = spanY >= spanX ? TEX_MAX : Math.max(256, Math.round(TEX_MAX * spanY / spanX));

  const box = document.createElement("div");
  box.style.cssText = `position:fixed;left:-${width + 100}px;top:0;width:${width}px;height:${height}px;`;
  document.body.append(box);

  const floorStyle = floorStyleOf(style);
  const m = new maplibregl.Map({
    container: box, style: floorStyle, bounds: [[w, s], [e, n]], fitBoundsOptions: { padding: 0 },
    interactive: false, attributionControl: false, pixelRatio: 1, fadeDuration: 0,
    canvasContextAttributes: { preserveDrawingBuffer: true },
  });
  try {
    await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error("map tiles took too long")), 30000);
      m.once("idle", () => { clearTimeout(t); resolve(); });
    });
    return snapshot(m, width, height);
  } finally {
    m.remove();
    box.remove();
  }
}

// The floor is only the ground: flat building outlines and floating labels are left out, because
// the 3D buildings stand in their place. Street names stay.
function floorStyleOf(style) {
  const floorStyle = JSON.parse(JSON.stringify(style));
  for (const layer of floorStyle.layers) {
    if (["building", "place-major", "place-minor", "poi", "housenumber"].includes(layer.id)) {
      layer.layout = { ...layer.layout, visibility: "none" };
    }
  }
  return floorStyle;
}
// A drawn map's picture and the features in its loaded tiles.
function snapshot(m, width, height) {
  const copy = document.createElement("canvas");
  copy.width = width;
  copy.height = height;
  copy.getContext("2d").drawImage(m.getCanvas(), 0, 0, width, height);
  const b = m.getBounds();
  // The building layer is hidden on the floor but its data is still in the loaded tiles.
  const buildings = tileBuildings(m.querySourceFeatures("osm", { sourceLayer: "building" }));
  // Roads, railways and bridges (tunnels are underground, so left out), and water.
  const roads = m.querySourceFeatures("osm", { sourceLayer: "transportation" })
    .filter((f) => ROAD_CLASSES.includes(f.properties.class) && f.properties.brunnel !== "tunnel");
  const water = m.querySourceFeatures("osm", { sourceLayer: "water" });
  // Green areas (woods, parks, grass, ...) for trees and grass.
  const green = ["landcover", "landuse", "park"].flatMap((layer) => m.querySourceFeatures("osm", { sourceLayer: layer }))
    .filter((f) => greenKind(f.properties));
  // Land use and points of interest, to tell what each building is (houses, shops, school, ...).
  const landuse = m.querySourceFeatures("osm", { sourceLayer: "landuse" }).filter((f) => f.properties.class);
  const pois = m.querySourceFeatures("osm", { sourceLayer: "poi" }).filter((f) => f.geometry.type === "Point");
  return { canvas: copy, bounds: [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()], buildings, roads, water, green, landuse, pois };
}

// A building that crosses a tile edge comes once per tile, each piece reaching a little past the
// edge (the tiles' buffer), so the pieces overlap. Cut every piece to its own tile so they meet
// exactly, and keep only the most detailed zoom when tiles of two zooms are loaded. Each building
// comes out on its own, with `group` naming the whole building its pieces belong to: pieces of the
// same feature that meet along a tile edge. (A feature can hold many buildings: some tiles merge
// buildings of the same height into one.) Outlines marked hide_3d are left out: their parts (each
// with its own height) are drawn instead, so drawing both would overlap.
function tileBuildings(features) {
  features = features.filter((f) => !f.properties.hide_3d);
  const best = new Map();
  for (const f of features) if (f.id != null) best.set(f.id, Math.max(best.get(f.id) ?? -1, f._z));
  const out = [], cuts = new Map();   // cuts: feature id -> [{ piece, line, from, to }] along tile edges
  for (const f of features) {
    if (f.id != null && f._z !== best.get(f.id)) continue;
    const n = 2 ** f._z;
    const lon = (x) => x / n * 360 - 180;
    const lat = (y) => Math.atan(Math.sinh(Math.PI * (1 - 2 * y / n))) * 180 / Math.PI;
    const box = [lon(f._x), lat(f._y + 1), lon(f._x + 1), lat(f._y)];
    for (const poly of polygonsOf(f.geometry)) {
      const outer = clipRing(poly[0], box);
      if (outer.length < 4) continue;                   // the outline itself is in this tile
      const piece = out.length;
      out.push({ id: f.id, group: piece, properties: f.properties,
        geometry: { type: "Polygon", coordinates: [outer, ...poly.slice(1).map((r) => clipRing(r, box)).filter((r) => r.length >= 4)] } });
      if (f.id == null) continue;
      // Stretches of the outline lying on the tile's edge: where it was cut.
      for (let i = 0; i + 1 < outer.length; i++) {
        const [p, q] = [outer[i], outer[i + 1]];
        for (const [k, v] of [[0, box[0]], [0, box[2]], [1, box[1]], [1, box[3]]]) {
          if (p[k] === v && q[k] === v) {
            const list = cuts.get(f.id) || [];
            list.push({ piece, line: `${k}:${v.toFixed(9)}`, from: Math.min(p[1 - k], q[1 - k]), to: Math.max(p[1 - k], q[1 - k]) });
            cuts.set(f.id, list);
          }
        }
      }
    }
  }
  // Join pieces whose cuts lie on the same edge line and overlap along it.
  const root = (i) => (out[i].group === i ? i : (out[i].group = root(out[i].group)));
  for (const list of cuts.values()) {
    for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
      const a = list[i], b = list[j];
      if (a.line === b.line && Math.min(a.to, b.to) - Math.max(a.from, b.from) > 1e-9) out[root(a.piece)].group = root(b.piece);
    }
  }
  out.forEach((f, i) => { f.group = root(i); });
  return out;
}

// Cut a closed ring to a lon/lat box (Sutherland-Hodgman; fine for any simple ring).
function clipRing(ring, [w, s, e, n]) {
  let pts = ring.slice(0, -1);
  const edges = [[(p) => p[0] >= w, (a, b) => cutX(a, b, w)], [(p) => p[0] <= e, (a, b) => cutX(a, b, e)],
                 [(p) => p[1] >= s, (a, b) => cutY(a, b, s)], [(p) => p[1] <= n, (a, b) => cutY(a, b, n)]];
  for (const [inside, cut] of edges) {
    const next = [];
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i], b = pts[(i + 1) % pts.length];
      if (inside(a)) { next.push(a); if (!inside(b)) next.push(cut(a, b)); }
      else if (inside(b)) next.push(cut(a, b));
    }
    pts = next;
    if (pts.length < 3) return [];
  }
  return [...pts, pts[0]];
}
const cutX = (a, b, x) => [x, a[1] + (b[1] - a[1]) * (x - a[0]) / (b[0] - a[0])];
const cutY = (a, b, y) => [a[0] + (b[0] - a[0]) * (y - a[1]) / (b[1] - a[1]), y];

// A grid of the ground over a local box (x0..x1, y0..y1), `cell` metres apart, raised by `lift`,
// with texture coordinates spanning the box (matching the street-map image over the same box).
function groundGrid(x0, y0, x1, y1, cell, ground, lift) {
  const nx = Math.min(400, Math.max(2, Math.ceil((x1 - x0) / cell))), ny = Math.min(400, Math.max(2, Math.ceil((y1 - y0) / cell)));
  const pos = new Float32Array((nx + 1) * (ny + 1) * 3), uv = new Float32Array((nx + 1) * (ny + 1) * 2), idx = [];
  for (let j = 0; j <= ny; j++) for (let i = 0; i <= nx; i++) {
    const k = j * (nx + 1) + i, x = x0 + (x1 - x0) * i / nx, y = y0 + (y1 - y0) * j / ny;
    pos.set([x, ground([x, y]) + lift, -y], k * 3);
    uv.set([i / nx, j / ny], k * 2);
    if (i < nx && j < ny) idx.push(k, k + 1, k + nx + 1, k + 1, k + nx + 2, k + nx + 1);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  g.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  // Height on the mesh at a point, following its triangles exactly (null outside the grid).
  const hv = (i, j) => pos[(j * (nx + 1) + i) * 3 + 1];
  const heightAt = ([x, y]) => {
    const fx = ((x - x0) / (x1 - x0)) * nx, fy = ((y - y0) / (y1 - y0)) * ny;
    if (fx < 0 || fy < 0 || fx > nx || fy > ny) return null;
    const i = Math.min(nx - 1, Math.floor(fx)), j = Math.min(ny - 1, Math.floor(fy)), u = fx - i, v = fy - j;
    const a = hv(i, j), b = hv(i + 1, j), c = hv(i, j + 1), d = hv(i + 1, j + 1);
    return u + v <= 1 ? a + u * (b - a) + v * (c - a) : d + (1 - u) * (c - d) + (1 - v) * (b - d);
  };
  return { geometry: g, heightAt };
}

// White where the polygons are, over a local box: used to cut a ground grid to their shape.
// fade: { fadeFrom, fadeTo } metres from the box's centre: fully shown inside fadeFrom, gone past fadeTo.
// clip: another mask (canvas) covering the same box; the result is cut to it.
function maskTexture(polys, [x0, y0, x1, y1], width, height, fade = null, clip = null) {
  const c = document.createElement("canvas");
  c.width = width;
  c.height = height;
  const g = c.getContext("2d");
  g.fillStyle = "#000";
  g.fillRect(0, 0, width, height);
  g.fillStyle = "#fff";
  const path = new Path2D();
  for (const poly of polys) for (const ring of poly) {
    ring.forEach(([x, y], i) => {
      const px = ((x - x0) / (x1 - x0)) * width, py = ((y1 - y) / (y1 - y0)) * height;
      if (i) path.lineTo(px, py); else path.moveTo(px, py);
    });
    path.closePath();
  }
  g.fill(path, "evenodd");
  if (fade) {
    const cx = width / 2, cy = height / 2, k = width / (x1 - x0);
    const grad = g.createRadialGradient(cx, cy, fade.fadeFrom * k, cx, cy, fade.fadeTo * k);
    grad.addColorStop(0, "#fff");
    grad.addColorStop(1, "#000");
    g.globalCompositeOperation = "multiply";
    g.fillStyle = grad;
    g.fillRect(0, 0, width, height);
    g.globalCompositeOperation = "source-over";
  }
  if (clip) {
    g.globalCompositeOperation = "multiply";
    g.drawImage(clip, 0, 0, width, height);
    g.globalCompositeOperation = "source-over";
  }
  const t = new THREE.CanvasTexture(c);
  t.generateMipmaps = false;
  t.minFilter = THREE.LinearFilter;
  return t;
}

// A ring with a point at least every `step` metres.
function resampleRing(ring, step) {
  const out = [];
  for (let i = 1; i < ring.length; i++) {
    const [ax, ay] = ring[i - 1], [bx, by] = ring[i];
    const n = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / step));
    for (let k = 0; k < n; k++) out.push([ax + (bx - ax) * k / n, ay + (by - ay) * k / n]);
  }
  out.push(out[0]);
  return out;
}

// Vertical walls along rings, from the ground down to `bottom`.
function skirt(rings, ground, bottom) {
  const pos = [];
  for (const ring of rings) {
    for (let i = 1; i < ring.length; i++) {
      const [ax, ay] = ring[i - 1], [bx, by] = ring[i], ha = ground([ax, ay]) - 0.05, hb = ground([bx, by]) - 0.05;
      pos.push(ax, ha, -ay, bx, hb, -by, ax, bottom, -ay, ax, bottom, -ay, bx, hb, -by, bx, bottom, -by);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.computeVertexNormals();
  return g;
}

// Each level half the size of the one before, down to 1×1.
function mipChain(image) {
  const levels = [image];
  let prev = image, w = image.width, h = image.height;
  while (w > 1 || h > 1) {
    w = Math.max(1, w >> 1);
    h = Math.max(1, h >> 1);
    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    const g = c.getContext("2d");
    g.imageSmoothingQuality = "high";
    g.drawImage(prev, 0, 0, w, h);
    levels.push(c);
    prev = c;
  }
  return levels;
}

// ---------- step 2: the 3D scene ----------
const toLocalRing = (ring, project) => ring.map((c) => project(c));

// What stands on one floor (the area's, or a map chunk's): water, buildings, roads and railways
// with bridges and street furniture, and plants. inside(p): whether a local point belongs to this
// floor (things are built once, by the floor they start in). stencil: this floor's stencil value.
// clip: the floor's mask (water is cut to it). Returns what walking needs: footprints, decks,
// roads, and the plants (for the wind).
// pause: when given (map chunks), awaited between the slow steps, so building a chunk is spread
// over several frames instead of freezing one.
async function buildContent({ group, keep, project, ground, floorGeo, texBounds, clip = null, cell, inside, stencil, region, biome, seed,
  buildings, roads, water, green, landuse, pois, pause = null }) {
  const breathe = async (label) => { if (pause) await pause(label); };
  const [tx0, ty0, tx1, ty1] = texBounds;
  // Water: the floor mesh again, a little higher, cut to the water areas, so it lies exactly on the ground.
  const waterPolys = water.flatMap((f) => polygonsOf(f.geometry))
    .map((poly) => poly.map((ring) => ring.map((c) => project(c))).filter((r) => r.length >= 4));
  if (waterPolys.length) {
    const waterGeo = keep(floorGeo.clone());
    waterGeo.translate(0, 0.08, 0);
    const waterMask = keep(maskTexture(waterPolys, [tx0, ty0, tx1, ty1], 2048, 2048, null, clip));
    const waterMesh = new THREE.Mesh(waterGeo, keep(overGround(new THREE.MeshPhongMaterial({ color: "#4f86b0", specular: "#cfe3f5",
      shininess: 90, alphaMap: waterMask, alphaTest: 0.5, stencilWrite: true, stencilRef: stencil, stencilFunc: THREE.EqualStencilFunc,
      stencilZPass: THREE.KeepStencilOp, stencilFail: THREE.KeepStencilOp, stencilZFail: THREE.KeepStencilOp }))));
    waterMesh.renderOrder = 1;
    group.add(waterMesh);
  }

  await breathe("after water + prep");
  // Buildings inside the area, extruded to their mapped heights. Footprints are kept for walking collisions.
  // A building cut at tile edges comes in pieces: its style, colour and size come from the whole.
  const seen = new Set(), footprints = [], whole = new Map();
  const pieces = buildings.flatMap((f) => polygonsOf(f.geometry).map((poly) => ({ f, poly, local: poly.map((r) => toLocalRing(r, project)) })));
  for (const { f, local } of pieces) {
    const w = whole.get(f.group) || { area: 0, base: Infinity, pieces: 0, seed: local[0][0] };
    w.area += ringArea(local[0]);
    for (const p of local[0]) if (p[0] < w.seed[0] || (p[0] === w.seed[0] && p[1] < w.seed[1])) w.seed = p;   // the same for every piece order
    w.base = Math.min(w.base, ...local[0].map(ground));
    w.pieces++;
    whole.set(f.group, w);
  }
  // What each building is used for: the land use it stands in (smallest area wins) and the points
  // of interest inside it (shops, school, church, ...).
  const uses = landuse.flatMap((f) => polygonsOf(f.geometry).map((poly) => {
    const ring = toLocalRing(poly[0], project);
    return { cls: f.properties.class, ring, size: ringArea(ring), box: ringBox(ring) };
  })).sort((a, b) => a.size - b.size);
  const useAt = ([x, y]) => uses.find((u) => x >= u.box[0] && x <= u.box[2] && y >= u.box[1] && y <= u.box[3] && insideRing([x, y], u.ring))?.cls;
  const poiGrid = new Map();
  for (const f of pois) {
    const [x, y] = project(f.geometry.coordinates), k = `${Math.floor(x / 20)},${Math.floor(y / 20)}`;
    if (!poiGrid.has(k)) poiGrid.set(k, []);
    poiGrid.get(k).push({ x, y, cls: f.properties.class });
  }
  const poisIn = (ring) => {
    const [x0, y0, x1, y1] = ringBox(ring), out = [];
    for (let gx = Math.floor(x0 / 20); gx <= Math.floor(x1 / 20); gx++) for (let gy = Math.floor(y0 / 20); gy <= Math.floor(y1 / 20); gy++) {
      for (const q of poiGrid.get(`${gx},${gy}`) || []) if (insideRing([q.x, q.y], ring)) out.push(q.cls);
    }
    return out;
  };

  // Streets come first: a building standing on the centre line of a street cars drive on is a
  // mapping error (passages under buildings are mapped as tunnels and left out), so it's not
  // built; every other ground-level footprint (here and round about) is what streets are fitted
  // between, so road surfaces, sidewalks and cars never run into a wall.
  const centre = new Map(), CC = 8;
  for (const f of roads) {
    const p = f.properties;
    if (p.brunnel === "bridge" || p.brunnel === "tunnel") continue;
    const way = classifyWay(p);
    if (way.rail || way.path || way.id === "track" || way.id === "service") continue;
    const g = f.geometry, parts = g.type === "LineString" ? [g.coordinates] : g.type === "MultiLineString" ? g.coordinates : [];
    for (const line of parts) {
      const pts = line.map((c) => project(c));
      for (let i = 1; i < pts.length; i++) {
        const [ax, ay] = pts[i - 1], [bx, by] = pts[i], n = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / 2));
        for (let k = 0; k <= n; k++) {
          const x = ax + (bx - ax) * k / n, y = ay + (by - ay) * k / n, key = `${Math.floor(x / CC)},${Math.floor(y / CC)}`;
          if (!centre.has(key)) centre.set(key, []);
          centre.get(key).push([x, y]);
        }
      }
    }
  }
  const onStreet = (ring) => {
    const [x0, y0, x1, y1] = ringBox(ring);
    for (let gx = Math.floor(x0 / CC); gx <= Math.floor(x1 / CC); gx++) for (let gy = Math.floor(y0 / CC); gy <= Math.floor(y1 / CC); gy++) {
      for (const q of centre.get(`${gx},${gy}`) || []) if (insideRing(q, ring) && ringDist(q, ring) > 0.5) return true;
    }
    return false;
  };
  const besideStreets = [];          // ground-level footprints, here and beyond, that streets fit between
  for (const { f, local } of pieces) {
    if ((Number(f.properties.render_min_height) || 0) < EYE && !onStreet(local[0])) besideStreets.push(local[0]);
  }

  const bld = buildingBuilder(), types = {};
  let count = 0, done = 0, onStreets = 0;
  for (const { f, poly, local } of pieces) {
    if (count >= MAX_BUILDINGS) break;
    if (pause && ++done % 80 === 0) await pause("80 buildings");
    const top = Number(f.properties.render_height) || 8;
    const bottom = Number(f.properties.render_min_height) || 0;
    if (top <= bottom) continue;
    const ring = poly[0];
    if (ring.length < 4 || !inside(local[0][0])) continue;
    const key = `${ring[0][0].toFixed(7)},${ring[0][1].toFixed(7)},${ring.length},${top}`;
    if (seen.has(key)) continue;  // the same piece can be listed twice
    seen.add(key);
    if (bottom < EYE && onStreet(local[0])) { onStreets++; continue; }
    const w = whole.get(f.group);
    const [bx0, by0, bx1, by1] = ringBox(local[0]);
    // Stand on the ground: the building's lowest corner, so no side floats on a slope (the whole
    // building's, so its pieces line up). Type, roof, facade and details from the generators.
    const type = generateBuilding(bld, { poly: local, base: w.base, top, bottom, area: w.area, seed: w.seed, whole: w.pieces === 1,
      landuse: useAt([(bx0 + bx1) / 2, (by0 + by1) / 2]), pois: poisIn(local[0]), colour: f.properties.colour, region });
    if (type) { types[type] = (types[type] || 0) + 1; count++; }
    if (bottom < EYE) footprints.push(local[0]);   // raised parts (bridges, overhangs) can be walked under
  }
  if (!bld.empty) group.add(new THREE.Mesh(keep(bld.geometry()), keep(buildingMaterial())));

  await breathe("after buildings");
  // Infrastructure: roads, bridges, railways and water (local metres).
  const lines = [];
  for (const f of roads) {
    const g = f.geometry, p = f.properties;
    const parts = g.type === "LineString" ? [g.coordinates] : g.type === "MultiLineString" ? g.coordinates : [];
    for (const line of parts) {
      if (line.length > 1) lines.push({ pts: line.map((c) => project(c)), cls: p.class, props: p, bridge: p.brunnel === "bridge", layer: p.layer });
    }
  }
  // Footprint grid, so street lights aren't put inside buildings.
  const fpGrid = new Map();
  footprints.forEach((r) => {
    const [x0, y0, x1, y1] = ringBox(r);
    for (let gx = Math.floor(x0 / 25); gx <= Math.floor(x1 / 25); gx++) for (let gy = Math.floor(y0 / 25); gy <= Math.floor(y1 / 25); gy++) {
      const k = `${gx},${gy}`;
      if (!fpGrid.has(k)) fpGrid.set(k, []);
      fpGrid.get(k).push(r);
    }
  });
  const inBuilding = ([x, y]) => (fpGrid.get(`${Math.floor(x / 25)},${Math.floor(y / 25)}`) || []).some((r) => insideRing([x, y], r));
  const infra = await buildInfrastructure({ pause, lines, besideStreets, inside, ground, step: Math.min(6, cell / 2), americas: !!region.yellow, blocked: inBuilding, stencil,
    inWater: (p) => waterPolys.some((poly) => { const b = poly.box ??= ringBox(poly[0]);
      return p[0] >= b[0] && p[0] <= b[2] && p[1] >= b[1] && p[1] <= b[3] && insideRing(p, poly[0]) && !poly.slice(1).some((r) => insideRing(p, r)); }) });
  group.add(infra.group);
  keep(infra);
  // Bridge pillars are obstacles when walking underneath.
  for (const [x, y] of infra.pillars) footprints.push([[x - 0.7, y - 0.7], [x + 0.7, y - 0.7], [x + 0.7, y + 0.7], [x - 0.7, y + 0.7], [x - 0.7, y - 0.7]]);
  await breathe("after infra");
  // Trees and grass in the green areas; tree trunks are obstacles when walking.
  const nature = await buildNature({ pause,
    areas: green.map((f) => ({ kind: greenKind(f.properties),
      polys: polygonsOf(f.geometry).map((poly) => poly.map((ring) => toLocalRing(ring, project))) })),
    buildings: footprints.slice(), roads: lines.map((l) => ({ pts: l.pts, half: (l.way.rail ? l.way.bed : l.way.total) / 2 + (l.bridge ? 1 : 0), way: l.bridge ? null : l.way })),
    water: waterPolys, inside, ground, biome, seed });
  group.add(nature.group);
  keep(nature);
  for (const [x, y] of nature.trunks) footprints.push([[x - 0.3, y - 0.3], [x + 0.3, y - 0.3], [x + 0.3, y + 0.3], [x - 0.3, y + 0.3], [x - 0.3, y - 0.3]]);
  // Streets at ground level (not railways or footpaths), so walking can start on one.
  const roadLines = lines.filter((l) => !l.bridge && !["rail", "transit", "path", "track"].includes(l.cls)).map((l) => l.pts);
  const decks = infra.decks;
  // Roads a car can use (carriageways, bridges included), with their half widths.
  // Roads a car can use, only where they run on this floor: the same road on the next floor (a
  // chunk) is fitted and lined with trees there, so each part keeps to its own stretch.
  const drivable = [];
  for (const l of lines) {
    if (l.way.rail || l.way.path || l.way.id === "track" || l.way.noCars) continue;
    for (let i = 1; i < l.pts.length; i++) {
      const a = l.pts[i - 1], b = l.pts[i];
      if (inside(a) || inside(b) || inside([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2])) drivable.push({ pts: [a, b], half: l.way.carriage / 2 });
    }
  }
  return { footprints, lines, decks, pillars: infra.pillars, roadLines, drivable, nature, types, waterPolys, onStreets, narrowed: infra.narrowed };
}

async function buildScene({ area, mapImage, bounds, buildings, roads, water, green, landuse, pois, terrain, addresses, neighbours, onChange, onCross, country, style }) {
  const project = makeProjection(area);
  // Ground height (m) at a local point, relative to the ground at the middle of the area.
  const [cw, cs, ce, cn] = area.properties.bbox;
  const base = terrain.sample((cw + ce) / 2, (cs + cn) / 2);
  const elevation = ([x, y]) => { const [lon, lat] = project.inverse([x, y]); return terrain.sample(lon, lat) - base; };
  // Inside the floor, heights are read from the floor mesh itself (not the raw elevation), so
  // everything placed on the ground sits exactly on what is drawn. Set once the floor is built.
  let ground = elevation;
  const areaPolys = polygonsOf(area.geometry);
  const areaLocal = areaPolys.map((p) => p.map((ring) => toLocalRing(ring, project)));
  const nbLocal = neighbours.map((nb) => ({ nb,
    polys: polygonsOf(nb.geometry).map((p) => p.map((ring) => toLocalRing(ring, project))) }));
  const canvas = $("v3-canvas");
  // Logarithmic depth keeps the floor, slab and building bases from flickering against each other.
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, logarithmicDepthBuffer: true, stencil: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(SKY);

  const [x0, y0] = project([area.properties.bbox[0], area.properties.bbox[1]]);
  const [x1, y1] = project([area.properties.bbox[2], area.properties.bbox[3]]);
  const size = Math.max(x1 - x0, y1 - y0, 60);
  scene.fog = new THREE.Fog(SKY, size * 2.5, size * 6);

  // Soft sky light plus the sun where it really is over the place now (or at the hour chosen in
  // the settings): golden hour, sunset, dusk and night with lit windows follow (sky3d.js).
  const hemi = new THREE.HemisphereLight("#eef4ff", "#9c8f7d", 0.9);
  scene.add(hemi);
  const sun = new THREE.DirectionalLight("#fff4e0", 2.6);
  sun.position.set(-size * 0.8, size * 0.9, size * 0.6);
  scene.add(sun);
  let nbPlane = null;      // hidden while travelling: streamed chunks cover the ground round the area
  const [bw, bs, be, bn] = area.properties.bbox;
  const sky = makeSky({ sun, hemi, night: NIGHT, at: [(bw + be) / 2, (bs + bn) / 2], size, getHour: () => settings.clock, scene, onNight: nightGlow,
    skyTargets: () => [scene.background, scene.fog.color, ...(nbPlane ? [nbPlane.material.color] : [])] });
  sky.refresh();
  active.sky = sky;

  const disposables = [];
  const keep = (x) => { disposables.push(x); return x; };

  // Floor: the area's shape, textured with its street map.
  const texture = keep(new THREE.CanvasTexture(mapImage));
  texture.colorSpace = THREE.SRGBColorSpace;
  // The smaller copies of the map used further away (mipmaps) are made here, not by the GPU:
  // some GPUs make them black for colour-corrected textures, darkening the distant floor.
  texture.mipmaps = mipChain(mapImage);
  texture.generateMipmaps = false;
  texture.anisotropy = renderer.capabilities.getMaxAnisotropy();
  const [tx0, ty0] = project([bounds[0], bounds[1]]);
  const [tx1, ty1] = project([bounds[2], bounds[3]]);
  // Floor: a mesh shaped by the real ground, with the street map draped over it, cut to the
  // area's shape by a mask. Lit, so slopes facing the sun are brighter (the colour is raised so
  // flat ground looks as bright as the map).
  const cell = Math.min(40, Math.max(3, size / 250));
  const floorGrid = groundGrid(tx0, ty0, tx1, ty1, cell, elevation, 0);
  const floorGeo = keep(floorGrid.geometry);
  ground = (p) => floorGrid.heightAt(p) ?? elevation(p);
  const floorMask = keep(maskTexture(areaLocal, [tx0, ty0, tx1, ty1], mapImage.width, mapImage.height));
  // The floor also marks its pixels (stencil 1), so ground-level roads and water draw only on it.
  const floor = new THREE.Mesh(floorGeo, keep(new THREE.MeshLambertMaterial({ map: texture, color: new THREE.Color(1.25, 1.25, 1.25),
    alphaMap: floorMask, alphaTest: 0.5,
    stencilWrite: true, stencilRef: 1, stencilFunc: THREE.AlwaysStencilFunc, stencilZPass: THREE.ReplaceStencilOp })));
  floor.renderOrder = 0;
  scene.add(floor);

  // Edge of the area: a skirt from the ground down below the lowest point, so it reads as a solid tile.
  const depth = Math.max(4, size * 0.02);
  const edge = areaLocal.flatMap((poly) => poly.map((ring) => resampleRing(ring, cell)));
  const bottom = Math.min(...edge.flat().map(ground)) - depth;
  scene.add(new THREE.Mesh(keep(skirt(edge, ground, bottom)),
    keep(new THREE.MeshLambertMaterial({ color: "#cdc3b4", side: THREE.DoubleSide }))));

  // Neighbouring areas as plain ground, so it's clear where you can walk on to (their map loads
  // when you step onto them). Kept a little lower, so the area's own floor always wins at the edge.
  // They are drawn in the background colour (unlit), so they blend into the sky around the area.
  if (nbLocal.length) {
    const ex = [x0 - (x1 - x0) / 2, y0 - (y1 - y0) / 2, x1 + (x1 - x0) / 2, y1 + (y1 - y0) / 2];
    const nbGeo = keep(groundGrid(...ex, cell * 2, elevation, -0.15).geometry);
    const nbMask = keep(maskTexture(nbLocal.flatMap((n) => n.polys), ex, 1024, 1024));
    nbPlane = new THREE.Mesh(nbGeo, keep(new THREE.MeshBasicMaterial({ color: SKY, alphaMap: nbMask, alphaTest: 0.5 })));
    sky.refresh();   // in the sky's colour
    scene.add(nbPlane);
  }

  // The region (by country) sets colourways and building habits; it also picks yellow or white centre lines.
  const region = regionOf(country, [(cw + ce) / 2, (cs + cn) / 2]);
  const biome = biomeOf(region.id, [(cw + ce) / 2, (cs + cn) / 2]);
  const homeGroup = new THREE.Group();
  scene.add(homeGroup);
  const content = await buildContent({ group: homeGroup, keep, project, ground, floorGeo, texBounds: [tx0, ty0, tx1, ty1], clip: floorMask.image,
    cell, inside: (pt) => insideArea(pt, areaLocal), stencil: 1, region, biome,
    seed: Math.floor(Math.abs(cw * 1e5 + cs * 3e5 + ce * 7e5 + cn * 11e5)), buildings, roads, water, green, landuse, pois });
  const { footprints, lines, decks, roadLines, drivable, nature } = content;
  active.buildingTypes = content.types;   // handy for checking from the console
  active.region = region.id;
  active.biome = biome;
  active.plants = nature.counts;
  active.decks = decks;
  window.scene3d = active;
  const minimap = makeMinimap({ mapImage, texBounds: [tx0, ty0, tx1, ty1], areaLocal, nbLocal, footprints });
  // Address pins (postal-code level).
  if (addresses.length) {
    const pinGeo = keep(new THREE.CylinderGeometry(1.6, 0.4, 10, 8));
    pinGeo.translate(0, 5, 0);
    const pins = new THREE.InstancedMesh(pinGeo, keep(new THREE.MeshLambertMaterial({ color: "#c2410c" })), addresses.length);
    const mtx = new THREE.Matrix4();
    addresses.forEach(([lon, lat], i) => {
      const [x, y] = project([lon, lat]);
      pins.setMatrixAt(i, mtx.makeTranslation(x, ground([x, y]), -y));
    });
    scene.add(pins);
  }

  // Overview camera: drag to move, two fingers / right-drag to turn, pinch / scroll to zoom.
  const camera = new THREE.PerspectiveCamera(50, 1, 0.1, Math.max(size * 20, 6000));   // far enough for streamed chunks
  const overviewPos = new THREE.Vector3(0, size * 0.55, size * 0.75);
  camera.position.copy(overviewPos);
  const controls = new MapControls(camera, canvas);
  controls.target.set(0, 0, 0);
  controls.enableDamping = true;
  controls.maxPolarAngle = Math.PI / 2 - 0.08;
  controls.minDistance = 15;
  controls.maxDistance = size * 3;
  controls.listenToKeyEvents(window);

  // The walkable world: the area, and the map chunks streamed round you while you travel.
  const world = makeWorld(elevation);
  world.add("home", { contains: (p) => insideArea(p, areaLocal), heightAt: floorGrid.heightAt, rings: footprints, roads: drivable, decks });
  const walk = makeWalker({ scene, world, camera, canvas, controls, areaLocal, nbLocal, roadLines, overviewPos,
    minimap, onChange, project, onCross });
  const streamer = makeStreamer({ scene, renderer, world, project, style, base, region, biome, areaLocal, minimap, elevation,
    onReady: () => walk.resettle() });
  disposables.push(streamer);
  active.world = world;
  active.areaHas = (p) => insideArea(p, areaLocal);
  active.streamer = streamer;
  active.walk = walk;
  window.walker3d = walk;     // handy for checking from the console
  active.project = project;
  // Start walking, cycling or driving: at the spot under the pointer (an icon dropped on the
  // scene), facing the way the camera looks; without a spot, from the area's centre.
  active.startTravel = (mode, cx, cy) => {
    let at = null;
    if (cx != null) {
      const r = canvas.getBoundingClientRect();
      const ray = new THREE.Raycaster();
      ray.setFromCamera(new THREE.Vector2(((cx - r.left) / r.width) * 2 - 1, -((cy - r.top) / r.height) * 2 + 1), camera);
      const o = ray.ray.origin, d = ray.ray.direction;
      let p = null;
      if (d.y < -1e-3) {
        // Where the ray meets the ground: a level plane, refined a few times to the terrain.
        let y = 0;
        for (let i = 0; i < 6; i++) {
          const t = (y - o.y) / d.y;
          if (t < 0) break;
          p = [o.x + d.x * t, -(o.z + d.z * t)];
          y = world.ground(p);
        }
      }
      if (!p || !world.walkable(p)) { hint("Drop it on ground that's loaded.", 3000); return; }
      const dir = new THREE.Vector3();
      camera.getWorldDirection(dir);
      at = { x: p[0], y: p[1], yaw: Math.atan2(-dir.x, -dir.z) };
    } else if (walk.on && walk.travel() === mode) { walk.exit(); return; }    // clicking the one in use stops
    walk.enter(at, mode);
  };
  // Set off on a journey (the commute): carry on from where you are in another way of travel, or,
  // not travelling yet, from `from` ([lon, lat], your door) if it's in this area, else the middle.
  // Falls back to the bike, then walking, where there's no road for the car. Returns the way used.
  active.setOff = (mode, from = null) => {
    let at = null;
    if (walk.on) at = { ...walk.state() };
    else if (from) {
      const p = project(from);
      if (insideArea(p, areaLocal)) at = { x: p[0], y: p[1], outward: true };
    }
    for (const m of mode === "drive" ? ["drive", "bike", "walk"] : mode === "bike" ? ["bike", "walk"] : ["walk"]) {
      if (walk.on && walk.travel() === m) return m;
      if (walk.enter(at, m) !== false) return m;
    }
    return walk.travel();
  };

  // ---- navigation in this area ----
  const routeGroup = new THREE.Group();
  scene.add(routeGroup);
  disposables.push({ dispose: () => routeGroup.traverse((o) => { o.geometry?.dispose(); o.material?.dispose(); }) });
  const [ax0, ay0, ax1, ay1] = [Math.min(...areaLocal.flat(2).map((p) => p[0])), Math.min(...areaLocal.flat(2).map((p) => p[1])),
    Math.max(...areaLocal.flat(2).map((p) => p[0])), Math.max(...areaLocal.flat(2).map((p) => p[1]))];
  // While travelling, the band is drawn for the stretch round you (redrawn as you go on).
  const nearArea = ([x, y]) => walk.on ? Math.hypot(x - walk.pos[0], y - walk.pos[1]) < 900
    : x > ax0 - 400 && x < ax1 + 400 && y > ay0 - 400 && y < ay1 + 400;
  active.nav = {
    // Where you are (walking, riding or driving), else the middle of what the camera looks at.
    here() {
      const p = walk.on ? walk.pos : [controls.target.x, -controls.target.z];
      const [lon, lat] = project.inverse(p);
      return { lon, lat, x: p[0], y: p[1] };
    },
    places: pois.filter((f) => f.properties.name).map((f) => ({ name: f.properties.name, kind: f.properties.class,
      lon: f.geometry.coordinates[0], lat: f.geometry.coordinates[1] })),
    // Show a route: a bright band on the ground here, and the line and flag on the minimap.
    show(route, dest) {
      routeGroup.traverse((o) => { o.geometry?.dispose(); o.material?.dispose(); });
      routeGroup.clear();
      if (!route) { minimap.setRoute(null, null); return; }
      const local = route.coords.map((c) => project(c));
      const destLocal = project([dest.lon, dest.lat]);
      minimap.setRoute(local, destLocal);
      // Only the stretch near you is drawn (a long route has thousands of points): resample just
      // the segments that come near, every 3 m. Runs broken by far segments stay separate.
      const pts = [];
      for (let i = 1; i < local.length; i++) {
        const [x0, y0] = local[i - 1], [x1, y1] = local[i];
        if (!nearArea([x0, y0]) && !nearArea([x1, y1])) continue;
        const n = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0) / 3));
        for (let k = 0; k <= n; k++) pts.push([x0 + (x1 - x0) * k / n, y0 + (y1 - y0) * k / n]);
      }
      const near = pts.filter(nearArea);
      const runs = [];
      for (const p of near) {
        const run = runs[runs.length - 1], prev = run?.[run.length - 1];
        if (!prev || Math.hypot(p[0] - prev[0], p[1] - prev[1]) > 5) runs.push([p]); else if (p[0] !== prev[0] || p[1] !== prev[1]) run.push(p);
      }
      const mat = overGround(new THREE.MeshBasicMaterial({ color: "#2f7de1", transparent: true, opacity: 0.8, depthWrite: false, side: THREE.DoubleSide }));
      for (const run of runs.filter((r) => r.length > 1)) {
        const band = new THREE.Mesh(routeBand(run, walk.travel() === "drive" ? 1.6 : 1.1, (p) => world.ground(p) + 0.3), mat);
        band.renderOrder = 3;
        routeGroup.add(band);
      }
      if (nearArea(destLocal)) {
        const pin = new THREE.Mesh(new THREE.CylinderGeometry(0.9, 0.15, 6, 10), new THREE.MeshLambertMaterial({ color: "#2f7de1" }));
        pin.position.set(destLocal[0], world.ground(destLocal) + 3.4, -destLocal[1]);
        routeGroup.add(pin);
      }
    },
    // Go straight to the destination: here if it's in this area, else the area there.
    skip(dest) {
      const p = project([dest.lon, dest.lat]);
      const state = { ...walk.state(), seamless: true };
      // Travelling, the map loads round wherever you are: just go there (it settles once loaded),
      // unless it's far (beyond ~40 km the area's local map distorts): then open the area there.
      const far = Math.hypot(p[0], p[1]) > 40000;
      if (insideArea(p, areaLocal) || (walk.on && !far)) {
        walk.enter({ ...state, x: p[0], y: p[1] }, walk.travel());
        return true;
      }
      if (!jumpTo) return false;
      walk.freeze?.();
      hint(`Going to ${dest.name}…`, 4000);
      Promise.resolve(jumpTo(dest.lon, dest.lat, { ...state, lon: dest.lon, lat: dest.lat })).then((ok) => {
        if (!ok) { walk.unfreeze(); hint("Couldn't open the place there on this map.", 4000); }
      });
      return true;
    },
  };
  if (nav?.route) active.nav.show(nav.route, nav.dest);
  // Navigating into a newly opened area (after a skip, or a route that couldn't be planned from
  // where you were): plan again from here once you're placed.
  if (nav && !nav.arrived) setTimeout(() => { if (nav && !nav.planning) { nav.along = 0; replan(); } }, 1500);
  const r1 = (v) => Math.round(v * 10) / 10;
  active.overviewState = () => ({ mode: "overview",
    cam: camera.position.toArray().map(r1), target: controls.target.toArray().map(r1) });
  active.setOverview = ({ cam, target }) => {
    if (cam?.length === 3) camera.position.fromArray(cam);
    if (target?.length === 3) controls.target.fromArray(target);
    controls.update();
  };

  const resize = () => {
    const { clientWidth: w, clientHeight: h } = canvas;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  };
  addEventListener("resize", resize);
  resize();

  const clock = new THREE.Clock();
  let frame = 0, shown = false, loadingSince = 0;
  const fogNear = scene.fog.near, fogFar = scene.fog.far;
  const tick = () => {
    frame = requestAnimationFrame(tick);
    const dt = Math.min(clock.getDelta(), 0.1);
    if (walk.on) { walk.update(dt); minimap.draw(walk.pos, walk.yaw()); } else controls.update();
    // Travelling: stream map chunks round you; fog at the edge of what's loaded.
    world.streaming = walk.on;
    if (nbPlane) nbPlane.visible = !walk.on;
    if (walk.on) {
      streamer.update(walk.pos, clock.elapsedTime);
      const r = streamer.radius();
      scene.fog.near += (r * 0.55 - scene.fog.near) * Math.min(1, dt);
      scene.fog.far += (r * 1.05 - scene.fog.far) * Math.min(1, dt);
      if (!streamer.readyAt(walk.pos)) {
        if (clock.elapsedTime - loadingSince > 1.5) hint("Loading the map round you…", 1500);
      } else loadingSince = clock.elapsedTime;
    } else {
      scene.fog.near += (fogNear - scene.fog.near) * Math.min(1, dt);
      scene.fog.far += (fogFar - scene.fog.far) * Math.min(1, dt);
    }
    streamer.tick(camera, clock.elapsedTime);
    nature.update(camera, clock.elapsedTime);        // wind, and which plants are drawn in full
    navTick(clock.elapsedTime);
    sky.update(clock.elapsedTime);
    sky.follow(camera);
    placeTick(clock.elapsedTime);
    renderer.render(scene, camera);
    if (!shown) { shown = true; canvas.style.visibility = "visible"; }   // first frame of the new area
  };
  tick();

  // keepInput: walking on into the next area, so pointer lock and held keys stay as they are.
  active.dispose = (keepInput = false) => {
    cancelAnimationFrame(frame);
    walk.dispose(keepInput);
    sky.dispose();
    removeEventListener("resize", resize);
    controls.stopListenToKeyEvents?.();
    controls.dispose();
    disposables.forEach((d) => d.dispose());
    renderer.dispose();
  };
}

// ---------- map chunks streamed round you while walking, cycling or driving ----------
// Instead of loading neighbourhood by neighbourhood, the ground round you is cut into square
// chunks (CHUNK m) on a fixed grid, each with its own street-map floor, terrain, buildings,
// roads, bridges and plants, built one at a time. Which chunks are wanted depends on where you
// are, where you're heading and how fast: a point ahead (further at speed) is loaded first and
// the radius grows with speed; chunks well behind you are cleared. The area you opened keeps its
// own floor; chunks fill in round it.
const CHUNK = 320, CHUNK_PX = 1024, MAX_CHUNKS = 56;
function makeStreamer({ scene, renderer, world, project, style, base, region, biome, areaLocal, minimap, elevation, onReady }) {
  // Wait for the next frame to be drawn, then go on: each step of a chunk gets its own frame.
  const pause = () => new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)));
  const chunks = new Map();          // "i,j" -> { state: "loading" | "ready" | "empty" | "failed", ... }
  const stencils = Array.from({ length: 250 }, (_, i) => i + 2);   // 1 is the area's floor
  let map = null, box = null, busy = false, last = null;
  const vel = [0, 0], lastPos = [0, 0];
  let lastT = 0, primed = false;
  const keyOf = (i, j) => `${i},${j}`;
  const centre = (i, j) => [(i + 0.5) * CHUNK, (j + 0.5) * CHUNK];

  // One offscreen map, reused for every chunk (moved, not rebuilt).
  async function shot(w, s, e, n) {
    if (!map) {
      box = document.createElement("div");
      box.style.cssText = `position:fixed;left:-${CHUNK_PX + 100}px;top:0;width:${CHUNK_PX}px;height:${CHUNK_PX}px;`;
      document.body.append(box);
      map = new maplibregl.Map({ container: box, style: floorStyleOf(style), bounds: [[w, s], [e, n]], fitBoundsOptions: { padding: 0 },
        interactive: false, attributionControl: false, pixelRatio: 1, fadeDuration: 0, canvasContextAttributes: { preserveDrawingBuffer: true } });
    } else map.fitBounds([[w, s], [e, n]], { padding: 0, animate: false });
    await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error("map tiles took too long")), 30000);
      map.once("idle", () => { clearTimeout(t); resolve(); });
      map.triggerRepaint();
    });
    return snapshot(map, CHUNK_PX, CHUNK_PX);
  }

  async function load(i, j) {
    const key = keyOf(i, j), x0 = i * CHUNK, y0 = j * CHUNK, x1 = x0 + CHUNK, y1 = y0 + CHUNK;
    const inSquare = ([x, y]) => x >= x0 && x < x1 && y >= y0 && y < y1;
    const inside = (p) => inSquare(p) && !insideArea(p, areaLocal);
    // A chunk wholly inside the area has nothing to add.
    let open = false;
    for (let a = 0; a <= 4 && !open; a++) for (let b = 0; b <= 4 && !open; b++) open = !insideArea([x0 + a * CHUNK / 4, y0 + b * CHUNK / 4], areaLocal);
    if (!open) { chunks.set(key, { state: "empty" }); return; }
    const entry = { state: "loading" };
    chunks.set(key, entry);
    const [w, s] = project.inverse([x0, y0]), [e, n] = project.inverse([x1, y1]);
    const m = 0.002;
    const [data, terrain] = await Promise.all([shot(w, s, e, n), loadTerrain([w - m, s - m, e + m, n + m])]);
    if (chunks.get(key) !== entry) return;                                      // dropped while loading
    await pause();
    const disposables = [];
    const keep = (x) => { disposables.push(x); return x; };
    const elev = terrain.flat ? elevation : ([x, y]) => { const [lon, lat] = project.inverse([x, y]); return terrain.sample(lon, lat) - base; };
    const [tx0, ty0] = project([data.bounds[0], data.bounds[1]]), [tx1, ty1] = project([data.bounds[2], data.bounds[3]]);
    const cell = 5;
    const floorGrid = groundGrid(tx0, ty0, tx1, ty1, cell, elev, 0);
    const floorGeo = keep(floorGrid.geometry);
    const ground = (p) => floorGrid.heightAt(p) ?? elev(p);
    const square = [[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]];
    const mask = keep(maskTexture([[square], ...areaLocal], [tx0, ty0, tx1, ty1], 512, 512));   // the square, less the area
    const texture = keep(new THREE.CanvasTexture(data.canvas));
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.mipmaps = mipChain(data.canvas);
    texture.generateMipmaps = false;
    await pause();
    renderer.initTexture(texture);                     // send it to the GPU now, not on the first frame it shows
    await pause();
    const stencil = stencils.shift() ?? 2;
    const group = new THREE.Group();
    const floor = new THREE.Mesh(floorGeo, keep(new THREE.MeshLambertMaterial({ map: texture, color: new THREE.Color(1.25, 1.25, 1.25),
      alphaMap: mask, alphaTest: 0.5, stencilWrite: true, stencilRef: stencil, stencilFunc: THREE.AlwaysStencilFunc, stencilZPass: THREE.ReplaceStencilOp })));
    floor.renderOrder = 0;
    group.add(floor);
    const content = await buildContent({ group, keep, project, ground, floorGeo, texBounds: [tx0, ty0, tx1, ty1], clip: mask.image, cell, inside, stencil,
      region, biome, seed: (Math.imul(i, 73856093) ^ Math.imul(j, 19349663)) >>> 0, ...data, pause });
    if (chunks.get(key) !== entry) { stencils.push(stencil); disposables.forEach((d) => d.dispose()); return; }
    await pause();
    scene.add(group);
    world.add(key, { contains: inside, heightAt: floorGrid.heightAt, rings: content.footprints, roads: content.drivable, decks: content.decks });
    minimap.addChunk(key, data.canvas, [tx0, ty0, tx1, ty1], content.footprints);
    Object.assign(entry, { state: "ready", group, nature: content.nature, stencil,
      dispose() {
        scene.remove(group);
        world.remove(key);
        minimap.removeChunk(key);
        disposables.forEach((d) => d.dispose());
        stencils.push(stencil);
      } });
    onReady?.();
  }

  // Wanted chunks, best first: round a point ahead of you (further at speed), within a radius
  // that grows with speed, plus the ones right round you.
  function plan(pos, speed) {
    const len = Math.hypot(vel[0], vel[1]) || 1;
    const lead = Math.min(600, speed * 9);
    const ahead = [pos[0] + vel[0] / len * lead, pos[1] + vel[1] / len * lead];
    const radius = CHUNK * (1.4 + speed / 8);
    const out = [];
    const i0 = Math.floor((Math.min(pos[0], ahead[0]) - radius) / CHUNK), i1 = Math.floor((Math.max(pos[0], ahead[0]) + radius) / CHUNK);
    const j0 = Math.floor((Math.min(pos[1], ahead[1]) - radius) / CHUNK), j1 = Math.floor((Math.max(pos[1], ahead[1]) + radius) / CHUNK);
    for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) {
      const c = centre(i, j), dAhead = Math.hypot(c[0] - ahead[0], c[1] - ahead[1]), dHere = Math.hypot(c[0] - pos[0], c[1] - pos[1]);
      if (dAhead > radius && dHere > CHUNK * 1.2) continue;
      out.push({ i, j, score: Math.min(dAhead, dHere) + 0.35 * dHere });
    }
    return { wanted: out.sort((a, b) => a.score - b.score), ahead, radius };
  }

  return {
    chunks,
    // Called every frame while walking, riding or driving: track speed and heading, start the
    // next wanted chunk if none is loading, and clear chunks left far behind.
    update(pos, t) {
      if (!primed) { lastPos[0] = pos[0]; lastPos[1] = pos[1]; lastT = t; primed = true; }
      const dt = t - lastT;
      if (dt > 0.25) {
        const k = Math.min(1, dt / 1.5);
        vel[0] += ((pos[0] - lastPos[0]) / dt - vel[0]) * k;
        vel[1] += ((pos[1] - lastPos[1]) / dt - vel[1]) * k;
        lastPos[0] = pos[0]; lastPos[1] = pos[1]; lastT = t;
      }
      const speed = Math.hypot(vel[0], vel[1]);
      if (last && t - last < 0.5) return;
      last = t;
      const { wanted, ahead, radius } = plan(pos, speed);
      if (!busy) {
        const next = wanted.find((c) => !chunks.has(keyOf(c.i, c.j)) || (chunks.get(keyOf(c.i, c.j)).state === "failed" && t > chunks.get(keyOf(c.i, c.j)).retry));
        if (next) {
          busy = true;
          load(next.i, next.j).catch((err) => {
            console.warn("chunk:", err);
            chunks.set(keyOf(next.i, next.j), { state: "failed", retry: t + 10 });
          }).finally(() => { busy = false; });
        }
      }
      // Clear chunks well outside both circles, and the furthest when there are too many.
      const keepR = radius + CHUNK * 1.5;
      const loaded = [...chunks.entries()].filter(([, c]) => c.state === "ready");
      for (const [key, c] of loaded) {
        const [i, j] = key.split(",").map(Number), m = centre(i, j);
        const far = Math.min(Math.hypot(m[0] - pos[0], m[1] - pos[1]), Math.hypot(m[0] - ahead[0], m[1] - ahead[1]));
        if (far > keepR || (loaded.length > MAX_CHUNKS && far > radius)) { c.dispose(); chunks.delete(key); }
      }
      for (const [key, c] of chunks) if (c.state === "empty" || c.state === "failed") {
        const [i, j] = key.split(",").map(Number), m = centre(i, j);
        if (Math.hypot(m[0] - pos[0], m[1] - pos[1]) > keepR * 2) chunks.delete(key);
      }
    },
    // Is the ground under a point loaded (the area, or a ready chunk)?
    readyAt(p) {
      if (insideArea(p, areaLocal)) return true;
      const c = chunks.get(keyOf(Math.floor(p[0] / CHUNK), Math.floor(p[1] / CHUNK)));
      return c?.state === "ready" || c?.state === "empty";
    },
    radius: () => CHUNK * (1.4 + Math.hypot(vel[0], vel[1]) / 8),
    tick(camera, t) { for (const c of chunks.values()) if (c.state === "ready") c.nature.update(camera, t); },
    dispose() {
      for (const c of chunks.values()) c.dispose?.();
      chunks.clear();
      map?.remove();
      box?.remove();
    },
  };
}

// ---------- the walkable world: the area and the map chunks loaded round it ----------
// Each part (the area, or a chunk) adds what walking needs: where it is (contains), its floor
// heights, building and tree footprints, drivable roads and bridge decks. Parts come and go as
// chunks load and unload; the walker asks the world, not any one part.
function makeWorld(fallbackGround) {
  const FC = 20, RC = 25;
  const parts = new Map();                         // id -> { contains, heightAt, decks, cells }
  const fGrid = new Map(), rGrid = new Map();     // cell -> [{ ring, id }] / [{ a, b, half, id }]
  let deckCache = null;
  const put = (grid, key, item, cells) => { let a = grid.get(key); if (!a) grid.set(key, a = []); a.push(item); cells.push([grid, key]); };
  const world = {
    streaming: false,
    add(id, { contains, heightAt = () => null, rings = [], roads = [], decks = [] }) {
      world.remove(id);
      const cells = [];
      for (const ring of rings) {
        const [x0, y0, x1, y1] = ringBox(ring), item = { ring, id };
        for (let gx = Math.floor(x0 / FC); gx <= Math.floor(x1 / FC); gx++) for (let gy = Math.floor(y0 / FC); gy <= Math.floor(y1 / FC); gy++) put(fGrid, `${gx},${gy}`, item, cells);
      }
      const segs = [];
      for (const r of roads) for (let i = 1; i < r.pts.length; i++) {
        const s = { a: r.pts[i - 1], b: r.pts[i], half: r.half, id };
        segs.push(s);
        for (let gx = Math.floor((Math.min(s.a[0], s.b[0]) - s.half) / RC); gx <= Math.floor((Math.max(s.a[0], s.b[0]) + s.half) / RC); gx++) {
          for (let gy = Math.floor((Math.min(s.a[1], s.b[1]) - s.half) / RC); gy <= Math.floor((Math.max(s.a[1], s.b[1]) + s.half) / RC); gy++) put(rGrid, `${gx},${gy}`, s, cells);
        }
      }
      parts.set(id, { contains, heightAt, decks, segs, cells });
      deckCache = null;
    },
    remove(id) {
      const part = parts.get(id);
      if (!part) return;
      const touched = new Set();
      for (const [grid, key] of part.cells) touched.add([grid, key]);
      for (const [grid, key] of touched) {
        const a = grid.get(key);
        if (!a) continue;
        const left = a.filter((it) => it.id !== id);
        if (left.length) grid.set(key, left); else grid.delete(key);
      }
      parts.delete(id);
      deckCache = null;
    },
    has: (id) => parts.has(id),
    ringsNear([x, y], r = 0) {
      const out = new Set();
      for (let gx = Math.floor((x - r) / FC); gx <= Math.floor((x + r) / FC); gx++) {
        for (let gy = Math.floor((y - r) / FC); gy <= Math.floor((y + r) / FC); gy++) for (const it of fGrid.get(`${gx},${gy}`) || []) out.add(it.ring);
      }
      return out;
    },
    segsNear: ([x, y]) => rGrid.get(`${Math.floor(x / RC)},${Math.floor(y / RC)}`) || [],
    *allSegs() { for (const p of parts.values()) yield* p.segs; },
    decks() {                                       // cached until a part comes or goes
      if (!deckCache) { deckCache = []; for (const p of parts.values()) deckCache.push(...p.decks); }
      return deckCache;
    },
    // The part a point belongs to, if loaded.
    partAt(p) { for (const part of parts.values()) if (part.contains(p)) return part; return null; },
    walkable: (p) => !!world.partAt(p),
    ground(p) {
      const part = world.partAt(p), h = part?.heightAt(p);
      return h ?? fallbackGround(p);
    },
  };
  return world;
}

// ---------- first-person walking ----------
// Desktop: click to look with the mouse, WASD / arrows to walk, Shift to run, Esc to stop.
// Phone: left thumb walks (joystick), right thumb looks around.
// You can't walk through buildings. The area's edge is a wall except where it is shared with a
// neighbouring area: stepping across there walks you on into that area.
function makeWalker({ scene, world, camera, canvas, controls, areaLocal, nbLocal, roadLines, overviewPos, minimap,
  onChange, project, onCross }) {
  const ground = (p) => world.ground(p);
  // The walker has a body: it keeps BODY metres from every wall, so the camera (10 cm near plane)
  // never comes close enough to cut through a wall and show the inside of a building.
  let BODY = TRAVEL.walk.body;              // per way of travel (a car is wider)
  const inBuilding = (p) => {
    for (const ring of world.ringsNear(p, BODY)) if (insideRing(p, ring) || ringDist(p, ring) < BODY) return true;
    return false;
  };
  const free = (p) => world.walkable(p) && !inBuilding(p);                 // on loaded ground, clear of walls
  const segNear = ({ a, b }, [x, y]) => {
    const vx = b[0] - a[0], vy = b[1] - a[1], l2 = vx * vx + vy * vy || 1;
    const t = Math.max(0, Math.min(1, ((x - a[0]) * vx + (y - a[1]) * vy) / l2));
    return { p: [a[0] + t * vx, a[1] + t * vy], d: Math.hypot(a[0] + t * vx - x, a[1] + t * vy - y), dir: [vx, vy] };
  };
  // The car's middle stays far enough in that its body (about 1.8 m wide) is on the carriageway.
  const onDrivable = (p) => world.segsNear(p).some((s) => segNear(s, p).d < Math.max(1.1, s.half - 0.75));
  // The nearest point on a drivable road within `max` m, heading the way closest to `yaw0`.
  function nearestRoad(p, max, yaw0) {
    let best = null;
    let seg = null;
    for (const s of world.allSegs()) {
      if (Math.abs(s.a[0] - p[0]) > max + 200 || Math.abs(s.a[1] - p[1]) > max + 200) continue;
      const n = segNear(s, p);
      if (n.d < max && (!best || n.d < best.d)) { best = n; seg = s; }
    }
    if (!best) return null;
    let yaw1 = Math.atan2(-best.dir[0], best.dir[1]);
    const diff = Math.atan2(Math.sin(yaw1 - yaw0), Math.cos(yaw1 - yaw0));
    if (Math.abs(diff) > Math.PI / 2) yaw1 += Math.PI;                         // drive the way you were facing
    // Keep to the right-hand lane when the road is wide enough.
    const s = seg || { half: 3 };
    const off = s.half > 3 ? Math.min(s.half / 2, 3) : 0;
    const right = [Math.cos(yaw1), Math.sin(yaw1)];
    return { p: [best.p[0] + right[0] * off, best.p[1] + right[1] * off], yaw: yaw1 };
  }
  const neighbourAt = (p) => nbLocal.find((n) => insideArea(p, n.polys));
  // Where you stand: the ground (0) or a bridge deck. From the current height you can step to a
  // surface at most STEP higher or lower, so you walk up a ramp onto a bridge, stay on it, and can
  // still walk under it; you can't step off its sides. Returns the new height, or null if blocked.
  const STEP = 0.7;
  let h = 0;
  function surface(p) {
    if (!world.walkable(p) && (world.streaming || !neighbourAt(p))) return null;
    let best = null;
    const g = ground(p);
    for (const c of [g, ...deckHeightsAt(world.decks(), p)]) {
      if (Math.abs(c - h) <= STEP && (best === null || c > best)) best = c;   // step up onto the highest in reach
    }
    if (best === null || (best - g < 2.5 && inBuilding(p))) return null;
    return best;
  }
  function nearestFree(p) {
    if (free(p)) return p;
    for (let r = 0.5; r <= 30; r += 0.5) {
      for (let t = 0; t < 16; t++) {
        const q = [p[0] + r * Math.cos(t * Math.PI / 8), p[1] + r * Math.sin(t * Math.PI / 8)];
        if (free(q)) return q;
      }
    }
    return null;
  }

  // Spawn: the centre of the area (its biggest piece). If a street runs within 150 m of it,
  // stand on the closest point of that street, facing along it; otherwise the nearest open spot.
  function spawn() {
    const c = centrePoint();
    let best = null;
    for (const line of roadLines) {
      for (let i = 0; i < line.length - 1; i++) {
        const [ax, ay] = line[i], [bx, by] = line[i + 1];
        const vx = bx - ax, vy = by - ay, len2 = vx * vx + vy * vy;
        if (!len2) continue;
        const t = Math.max(0, Math.min(1, ((c[0] - ax) * vx + (c[1] - ay) * vy) / len2));
        const p = [ax + t * vx, ay + t * vy], d = Math.hypot(p[0] - c[0], p[1] - c[1]);
        if (d < 150 && (!best || d < best.d) && free(p)) best = { p, d, yaw: Math.atan2(-vx, vy) };
      }
    }
    return best ? { p: best.p, yaw: best.yaw } : { p: c, yaw: 0 };
  }
  function centrePoint() {
    const ringArea = (r) => r.reduce((s, [x1, y1], i) => { const [x2, y2] = r[(i + 1) % r.length]; return s + x1 * y2 - x2 * y1; }, 0) / 2;
    const outer = areaLocal.map((p) => p[0]).reduce((a, b) => (Math.abs(ringArea(b)) > Math.abs(ringArea(a)) ? b : a));
    let cx = 0, cy = 0, a = 0;
    for (let i = 0; i < outer.length - 1; i++) {
      const [x1, y1] = outer[i], [x2, y2] = outer[i + 1], c = x1 * y2 - x2 * y1;
      cx += (x1 + x2) * c; cy += (y1 + y2) * c; a += c;
    }
    const centre = a ? [cx / (3 * a), cy / (3 * a)] : outer[0];
    if (free(centre)) return centre;
    for (let r = 2; r < 2000; r += 2) {                 // spiral outwards to the nearest free spot
      for (let t = 0; t < 16; t++) {
        const p = [centre[0] + r * Math.cos(t * Math.PI / 8), centre[1] + r * Math.sin(t * Math.PI / 8)];
        if (free(p)) return p;
      }
    }
    return centre;
  }

  let yaw = 0, pitch = 0;
  let travel = "walk", speedNow = 0, lookYaw = 0, settling = false;
  // Bike and car (third person): speed along the heading (m/s), front-wheel angle, distance run
  // (turns the wheels), lean or roll and pitch of the body, and the camera orbit round them.
  let steerNow = 0, distRun = 0, leanNow = 0, pitchNow = 0, accelNow = 0;
  let orbitYaw = 0, orbitPitch = 0, orbitIdle = 99, camDist = null, lastDt = 1 / 60, snapCam = true;
  const vehicles = makeVehicles(scene);
  let frozen = false;                       // stepped into a neighbour: wait here while it loads
  const pos = [0, 0];                       // local metres (x east, y north)
  const lastInside = [0, 0];
  const { keys, stick, look, mouse } = input;
  const w = {
    on: false,
    pos,
    yaw: () => yaw,
    travel: () => travel,
    speed: () => speedNow,
    view: () => views[travel],
    // Switch between first and third person for the way you're travelling (kept per way).
    toggleView() {
      if (!w.on) return;
      views[travel] = views[travel] === "first" ? "third" : "first";
      saveViews();
      vehicles.show(travel, views[travel] === "first");
      lookYaw = 0; pitch = 0; orbitYaw = 0; orbitPitch = 0; camDist = null; snapCam = true;
      camera.fov = tuned(travel).fov;
      camera.updateProjectionMatrix();
      markView();
      place();
    },
    settling: () => settling,
    // The map under you has just loaded: move off any wall onto open ground (the car onto a road).
    resettle() {
      if (!w.on || !settling || !world.walkable(pos)) return;
      settling = false;
      if (travel === "drive") {
        const r = nearestRoad(pos, 200, yaw);
        if (r) { pos[0] = r.p[0]; pos[1] = r.p[1]; yaw = r.yaw; }
      } else {
        const q = nearestFree(pos);
        if (q) { pos[0] = q[0]; pos[1] = q[1]; }
      }
      h = ground(pos);
      snapCam = true;
      place();
    },
    // Settings changed: field of view and minimap now; speeds and the rest apply as you go.
    retune() {
      if (!w.on) return;
      camera.fov = tuned(travel).fov;
      camera.updateProjectionMatrix();
      if (settings.minimap) minimap.show(); else minimap.hide();
    },
    state: () => ({ mode: "walk", travel, x: Math.round(pos[0] * 10) / 10, y: Math.round(pos[1] * 10) / 10,
      yaw: Math.round(yaw * 1000) / 1000, pitch: Math.round(pitch * 1000) / 1000, h: Math.round(h * 100) / 100 }),
    // at: a saved walk state to continue from (or a dropped spot); otherwise start at the area's
    // centre. how: "walk", "bike" or "drive" (else the saved one, else walking). Returns false if
    // there is nowhere to do it (no road near to drive on).
    enter(at = null, how = null) {
      const mode = TRAVEL[how] ? how : TRAVEL[at?.travel] ? at.travel : "walk";
      BODY = TRAVEL[mode].body;
      let p = at && Number.isFinite(at.x) && Number.isFinite(at.y) ? [at.x, at.y] : null;
      let startYaw = at?.yaw ?? null;
      // A spot whose map isn't loaded yet: stand there and settle (onto a road for the car)
      // once its chunk has loaded.
      settling = !!(p && !world.walkable(p) && !insideArea(p, areaLocal));
      if (settling) { /* keep p as it is */ } else if (mode === "drive") {
        const from = p || spawn().p;
        const r = nearestRoad(from, p ? 60 : 400, startYaw ?? yaw);
        if (!r) { BODY = TRAVEL[travel].body; hint("There's no road here to drive on. Drop the car on a street.", 4000); return false; }
        p = r.p;
        if (!at?.seamless || startYaw == null) startYaw = r.yaw;
      } else if (p) {
        const door = p;
        p = nearestFree(p);
        // Starting at an address (home or work): step out of the door a few metres, facing away
        // from the building.
        if (at?.outward && p && (p[0] !== door[0] || p[1] !== door[1])) {
          const dx = p[0] - door[0], dy = p[1] - door[1], l = Math.hypot(dx, dy);
          const q = [p[0] + (dx / l) * 4, p[1] + (dy / l) * 4];
          if (free(q)) p = q;
          startYaw = Math.atan2(-dx, dy);
        }
      }
      else if (mode === "bike") {                       // from the centre: ride in the right-hand lane
        const r = nearestRoad(spawn().p, 400, yaw);
        if (r && free(r.p)) { p = r.p; startYaw = r.yaw; }
      }
      travel = mode;
      speedNow = 0; lookYaw = 0;
      if (p) {
        pos[0] = p[0]; pos[1] = p[1];
        yaw = startYaw || 0; pitch = at?.pitch || 0;
      } else {
        const s = spawn();
        pos[0] = s.p[0]; pos[1] = s.p[1];
        yaw = s.yaw; pitch = 0;
      }
      controls.enabled = false;
      camera.fov = tuned(mode).fov;
      camera.updateProjectionMatrix();
      vehicles.show(mode, views[mode] === "first");
      steerNow = leanNow = pitchNow = accelNow = 0; orbitYaw = orbitPitch = 0; camDist = null; snapCam = true;
      w.on = true;
      h = ground(pos);
      frozen = false;
      lastInside[0] = pos[0]; lastInside[1] = pos[1];
      place();
      $("v3-walk-label").textContent = TRAVEL[mode].stop;
      markView();
      document.querySelectorAll("#v3-modes button").forEach((b) => b.classList.toggle("on", b.dataset.mode === mode));
      if (settings.minimap) minimap.show(); else minimap.hide();
      if (!at?.seamless) {
        const touch = matchMedia("(pointer: coarse)").matches;
        const verb = mode === "drive" ? "drive" : "pedal";
        hint(mode === "walk"
          ? (touch ? "Left thumb to walk · right thumb to look around"
            : "Click to look with the mouse · WASD or arrows to walk · Shift to run · V for first / third person · Esc to stop")
          : touch ? `Left thumb: up to ${verb}, down to brake, sideways to steer · right thumb to look round`
            : `W or ↑ to ${verb} · S or ↓ to brake${mode === "drive" ? " and reverse" : ""} · A D or ← → to steer · Shift for speed · Space to stop hard · mouse to look round, scroll to zoom · V for first / third person · Esc to stop`, 9000);
      }
      onChange();
      return true;
    },
    // Jump straight to a position and heading (following someone else's walk).
    teleport(at) {
      if (!Number.isFinite(at.x) || !Number.isFinite(at.y)) return;
      const onDeck = Number.isFinite(at.h) && at.h - ground([at.x, at.y]) > 2.5;
      const p = onDeck ? [at.x, at.y] : nearestFree([at.x, at.y]) || [at.x, at.y];   // never inside a wall
      pos[0] = p[0]; pos[1] = p[1];
      yaw = at.yaw || 0; pitch = at.pitch || 0;
      if (TRAVEL[at.travel] && at.travel !== travel) {
        travel = at.travel; BODY = TRAVEL[travel].body; vehicles.show(travel, views[travel] === "first"); snapCam = true;
        camera.fov = tuned(travel).fov; camera.updateProjectionMatrix();
      }
      h = Number.isFinite(at.h) ? at.h : ground(pos);   // on a bridge deck too
      lastInside[0] = pos[0]; lastInside[1] = pos[1];
      place();
    },
    // Hold still while another area loads (skipping to a destination there).
    freeze() { frozen = true; },
    // The neighbour couldn't be loaded: step back into this area and carry on.
    unfreeze() {
      frozen = false;
      pos[0] = lastInside[0]; pos[1] = lastInside[1];
    },
    exit() {
      w.on = false;
      if (document.pointerLockElement === canvas) document.exitPointerLock();
      keys.clear();
      stick.id = look.id = null;
      $("v3-stick").hidden = true;
      camera.fov = 50;
      camera.updateProjectionMatrix();
      vehicles.show(null);
      $("v3-view").hidden = true;
      document.querySelectorAll("#v3-modes button").forEach((b) => b.classList.remove("on"));
      camera.position.copy(overviewPos);
      controls.target.set(0, 0, 0);
      controls.enabled = true;
      controls.update();
      $("v3-walk-label").textContent = "Walk";
      minimap.hide();
      onChange();
    },
    update(dt) {
      let f = 0, s = 0;
      if (keys.has("KeyW") || keys.has("ArrowUp")) f += 1;
      if (keys.has("KeyS") || keys.has("ArrowDown")) f -= 1;
      if (keys.has("KeyD") || keys.has("ArrowRight")) s += 1;
      if (keys.has("KeyA") || keys.has("ArrowLeft")) s -= 1;
      const T = tuned(travel), fast = keys.has("ShiftLeft") || keys.has("ShiftRight");
      let speed = fast ? T.fast : T.speed;
      let stickF = 0, stickS = 0, stickMag = 0;
      if (stick.id !== null) {
        const r = 50;
        stickMag = Math.min(1, Math.hypot(stick.dx, stick.dy) / r);
        if (stickMag > 0.1) {
          const ang = Math.atan2(stick.dx, -stick.dy);
          stickF = Math.cos(ang); stickS = Math.sin(ang);
          f = stickF; s = stickS;
          speed = T.speed + (T.fast - T.speed) * Math.max(0, (stickMag - 0.6) / 0.4);   // push further to go faster
        }
      }
      let moved = false;
      lastDt = dt;
      if (travel !== "walk" && !frozen) moved = ride(dt, T, f, s, fast, stickF * stickMag, stickS * stickMag);
      const len = Math.hypot(f, s);
      if (travel === "walk" && len > 0 && !frozen) {
        f /= len; s /= len;
        // Facing direction on the ground: yaw 0 = north (+y local).
        const dx = (Math.sin(-yaw) * f + Math.cos(yaw) * s) * speed * dt;
        const dy = (Math.cos(yaw) * f + Math.sin(yaw) * s) * speed * dt;
        // Slide along walls: try both axes, then each one alone.
        for (const [mx, my] of [[dx, dy], [dx, 0], [0, dy]]) {
          const s = surface([pos[0] + mx, pos[1] + my]);
          if (s !== null) { pos[0] += mx; pos[1] += my; h = s; distRun += Math.hypot(mx, my); break; }
        }
        moved = true;
      }
      if (moved) {
        if (world.walkable(pos)) { lastInside[0] = pos[0]; lastInside[1] = pos[1]; }
        else if (!world.streaming) {
          const n = neighbourAt(pos);
          if (n) {
            frozen = true;
            const [lon, lat] = project.inverse(pos);
            onCross(n.nb, { mode: "walk", travel, lon, lat, yaw, pitch, seamless: true });
          }
        }
      }
      place();
    },
    dispose(keepInput = false) {
      removeEventListener("keydown", onKeyDown);
      removeEventListener("keyup", onKeyUp);
      canvas.removeEventListener("pointerdown", onDown);
      canvas.removeEventListener("wheel", onWheel);
      vehicles.dispose();
      removeEventListener("pointermove", onMove);
      removeEventListener("pointerup", onUp);
      removeEventListener("pointercancel", onUp);
      document.removeEventListener("mousemove", onLockedMove);
      $("v3-walk").onclick = null;
      if (!keepInput && document.pointerLockElement === canvas) document.exitPointerLock();
    },
  };

  // ---- riding and driving: a bicycle model (the front wheels steer, the back ones follow) ----
  // throttle/steer: -1..1 from the keys (f, s) or the thumb stick. Returns whether it moved.
  function ride(dt, T, f, s, fast, stickThrottle, stickSteer) {
    const car = travel === "drive";
    const onStick = stick.id !== null;
    const throttle = onStick ? stickThrottle : f, steerIn = onStick ? stickSteer : s;
    const top = onStick ? T.speed + (T.fast - T.speed) * Math.max(0, (Math.abs(stickThrottle) - 0.6) / 0.4) : fast ? T.fast : T.speed;
    const brakeHard = keys.has("Space");
    // Steering: the wheels turn toward the input at a steady rate; less lock at speed.
    const lock = T.steer / (1 + Math.abs(speedNow) / (car ? 9 : 6));
    const target = steerIn * lock;
    steerNow += Math.max(-2.5 * dt, Math.min(2.5 * dt, target - steerNow));
    if (!steerIn) steerNow *= Math.max(0, 1 - 4 * dt);                  // self-centring
    // Speed: power falls off toward the top speed; brakes; reverse; air drag and rolling resistance.
    let a = 0;
    if (brakeHard) a = -Math.sign(speedNow) * T.brake * 1.2;
    else if (throttle > 0) a = speedNow < -0.2 ? T.brake : T.power * throttle * Math.max(0, 1 - speedNow / top);
    else if (throttle < 0) a = speedNow > 0.2 ? -T.brake * -throttle : -T.power * 0.6 * -throttle;
    a -= T.drag * speedNow * Math.abs(speedNow);
    if (!throttle || brakeHard) a -= Math.sign(speedNow) * T.roll;
    const before = speedNow;
    speedNow += a * dt;
    if ((before > 0 && speedNow < 0 || before < 0 && speedNow > 0) && (!throttle || brakeHard)) speedNow = 0;   // brakes stop, don't reverse
    if (speedNow > top + 0.3) speedNow -= T.brake * 0.5 * dt;
    speedNow = Math.max(-T.reverse, speedNow);
    accelNow += ((speedNow - before) / dt - accelNow) * Math.min(1, 6 * dt);
    // Heading: turn rate from speed, wheelbase and the front-wheel angle.
    yaw -= speedNow / T.wheelbase * Math.tan(steerNow) * dt;
    // Body: a bike leans into the turn (balance), a car rolls out of it and pitches on the brakes.
    const lateral = speedNow * speedNow / T.wheelbase * Math.tan(steerNow);
    const leanTo = car ? Math.max(-0.06, Math.min(0.06, lateral * 0.008)) : Math.max(-0.6, Math.min(0.6, Math.atan(lateral / 9.81)));
    leanNow += (leanTo - leanNow) * Math.min(1, 5 * dt);
    pitchNow += ((car ? Math.max(-0.05, Math.min(0.05, -accelNow * 0.006)) : 0) - pitchNow) * Math.min(1, 5 * dt);

    const step = speedNow * dt;
    if (!step) return false;
    const fx = -Math.sin(yaw), fy = Math.cos(yaw);
    // Where it may be: a car on drivable roads (and clear of walls ahead), a bike anywhere open.
    const ok = (p) => {
      if (car && !onDrivable(p) && (world.streaming || !neighbourAt(p))) return null;
      if (car && inBuilding([p[0] + fx * 1.6 * Math.sign(speedNow || 1), p[1] + fy * 1.6 * Math.sign(speedNow || 1)])) return null;
      return surface(p);
    };
    const next = [pos[0] + fx * step, pos[1] + fy * step];
    let sh = ok(next);
    if (sh !== null) { pos[0] = next[0]; pos[1] = next[1]; h = sh; distRun += step; return true; }
    // Blocked: slide along what's in the way (the road's edge for a car, the wall for a bike),
    // losing speed, or bounce back if there's no way along.
    const slides = [];
    if (car) {
      let best = null;
      for (const sg of world.segsNear(pos)) {
        const n = segNear(sg, pos);
        if (!best || n.d < best.d) best = n;
      }
      if (best) {
        const l = Math.hypot(best.dir[0], best.dir[1]) || 1, tx = best.dir[0] / l, ty = best.dir[1] / l;
        const along = fx * tx + fy * ty;
        slides.push([tx * step * along, ty * step * along]);
      }
    } else slides.push([fx * step, 0], [0, fy * step]);
    for (const [mx, my] of slides) {
      const p = [pos[0] + mx, pos[1] + my];
      sh = Math.hypot(mx, my) > 1e-4 ? ok(p) : null;
      if (sh !== null) {
        pos[0] = p[0]; pos[1] = p[1]; h = sh;
        distRun += Math.sign(step) * Math.hypot(mx, my);
        speedNow *= Math.max(0, 1 - 2.5 * dt);
        // Turn gently to follow the edge.
        const want = Math.atan2(-mx * Math.sign(step), my * Math.sign(step));
        yaw += Math.atan2(Math.sin(want - yaw), Math.cos(want - yaw)) * Math.min(1, 3 * dt);
        return true;
      }
    }
    speedNow = -speedNow * settings.bounce;      // bounce back off the obstacle (the setting)
    return false;
  }

  // ---- the camera: first person when walking; behind the bike or car otherwise ----
  const camTarget = new THREE.Vector3(), camWant = new THREE.Vector3();
  const insideFootprint = (p) => [...world.ringsNear(p)].some((ring) => insideRing(p, ring));
  // The view button: which view you're in, shown only while travelling.
  function markView() {
    const b = $("v3-view");
    if (!b) return;
    b.hidden = !w.on;
    const first = views[travel] === "first";
    b.querySelector("span").textContent = first ? "1st" : "3rd";
    b.title = first ? "First person: switch to third person (V)" : "Third person: switch to first person (V)";
    b.setAttribute("aria-label", b.title);
  }
  function place() {
    const T = tuned(travel), dt = Math.min(lastDt, 0.1), first = views[travel] === "first";
    // Wheels and feet on the surface you see: roads and paths are drawn a little above the bare
    // ground; on a bridge deck, h already is the deck.
    const onDeck = h - ground(pos) > 0.5;
    const surfaceH = h + (onDeck ? 0.02 : travel === "walk" ? 0.12 : 0.22);
    vehicles.update({ x: pos[0], y: pos[1], h: surfaceH, yaw, dist: distRun, steer: steerNow, lean: leanNow, roll: leanNow, pitch: pitchNow });
    if (first) {
      if (travel === "walk") camera.position.set(pos[0], T.eye + h, -pos[1]);
      else {
        // From the saddle, or the driver's seat (on the left, a little forward of the middle).
        const fx = -Math.sin(yaw), fy = Math.cos(yaw), rx = Math.cos(yaw), ry = Math.sin(yaw);
        // On the bike, over the saddle, so the bars and front wheel are in view below.
        const ahead = travel === "drive" ? 0.1 : -0.42, side = travel === "drive" ? -0.38 : 0;
        camera.position.set(pos[0] + fx * ahead + rx * side, surfaceH + (travel === "drive" ? 1.18 : 1.5), -(pos[1] + fy * ahead + ry * side));
      }
      camera.rotation.set(pitch, yaw + lookYaw, travel === "bike" ? -leanNow * 0.6 : 0, "YXZ");
      // Looking round eases back to straight ahead once you're moving.
      if (travel !== "walk" && Math.abs(speedNow) > 1) lookYaw *= Math.max(0, 1 - 1.5 * dt);
      return;
    }
    // The orbit swings back behind when moving and left alone for a moment.
    orbitIdle += dt;
    const moving = travel === "walk" ? keys.size > 0 || stick.id !== null : Math.abs(speedNow) > 0.8;
    if (moving && orbitIdle > 1.2) {
      orbitYaw *= Math.max(0, 1 - 2 * dt);
      orbitPitch *= Math.max(0, 1 - 2 * dt);
    }
    const behind = yaw + orbitYaw;
    const elev = Math.max(-0.15, Math.min(1.2, 0.18 + orbitPitch));
    const dist = camDist ?? T.dist;
    camTarget.set(pos[0], h + T.height * 0.6, -pos[1]);
    // Walking: over the right shoulder, so the walker doesn't hide the way ahead.
    const shoulder = travel === "walk" ? 0.55 : 0;
    const sx = Math.cos(yaw) * shoulder, sy = Math.sin(yaw) * shoulder;
    camTarget.x += sx; camTarget.z -= sy;
    // Behind = the opposite of the heading (forward is -sin(yaw), cos(yaw) in plan).
    const bx = Math.sin(behind), by = -Math.cos(behind);
    // Pull in where a building stands between the vehicle and the camera.
    let d = dist;
    for (let k = 1; k <= 8; k++) {
      const t = dist * k / 8, p = [pos[0] + bx * t * Math.cos(elev), pos[1] + by * t * Math.cos(elev)];
      if (insideFootprint(p)) { d = Math.max(1.2, dist * (k - 1) / 8); break; }
    }
    camWant.set(pos[0] + sx + bx * d * Math.cos(elev), h + T.height + d * Math.sin(elev), -(pos[1] + sy + by * d * Math.cos(elev)));
    const g = ground([camWant.x, -camWant.z]);
    if (camWant.y < g + 0.6) camWant.y = g + 0.6;                       // never under the ground
    if (snapCam) { camera.position.copy(camWant); snapCam = false; }
    else camera.position.lerp(camWant, 1 - Math.exp(-dt * 7 * settings.camSmooth));
    camera.lookAt(camTarget);
  }
  function turn(dx, dy, k, touch = false) {
    k *= touch ? settings.touchLook : settings.look;
    if (settings.invertY) dy = -dy;
    const first = views[travel] === "first";
    if (first && travel !== "walk") {                                     // look round from the saddle or seat
      lookYaw = Math.max(-2.6, Math.min(2.6, lookYaw - dx * k));
      pitch = Math.max(-1.2, Math.min(1.2, pitch - dy * k));
      return;
    }
    if (!first && travel === "walk") {                                    // turn the walker; tilt the camera
      yaw -= dx * k;
      orbitPitch = Math.max(-0.3, Math.min(1.0, orbitPitch + dy * k));
      return;
    }
    if (!first) {                                                         // orbit round the bike or car
      orbitYaw -= dx * k;
      orbitPitch = Math.max(-0.3, Math.min(1.0, orbitPitch + dy * k));
      orbitIdle = 0;
      return;
    }
    yaw -= dx * k;
    pitch = Math.max(-1.4, Math.min(1.4, pitch - dy * k));
  }
  // Scroll to bring the camera closer or further (bike and car).
  const onWheel = (e) => {
    if (!w.on || views[travel] === "first") return;
    const T = tuned(travel);
    camDist = Math.max(2.5, Math.min(40, (camDist ?? T.dist) * (e.deltaY > 0 ? 1.12 : 0.89)));
    e.preventDefault();
  };
  canvas.addEventListener("wheel", onWheel, { passive: false });

  const typing = (e) => /^(INPUT|TEXTAREA|SELECT)$/.test(e.target?.tagName) || e.target?.isContentEditable;
  const onKeyDown = (e) => {
    if (!w.on || typing(e)) return;
    if (e.code === "KeyV" && !e.repeat) { w.toggleView(); return; }       // first / third person
    keys.add(e.code);
    if (e.code.startsWith("Arrow") || e.code === "Space") e.preventDefault();
  };
  const onKeyUp = (e) => keys.delete(e.code);
  const onLockedMove = (e) => { if (w.on && document.pointerLockElement === canvas) turn(e.movementX, e.movementY, 0.0022); };

  function onDown(e) {
    if (!w.on) return;
    if (e.pointerType === "touch") {
      const r = canvas.getBoundingClientRect();
      if (e.clientX - r.left < r.width / 2 && stick.id === null) {
        Object.assign(stick, { id: e.pointerId, x0: e.clientX, y0: e.clientY, dx: 0, dy: 0 });
        const base = $("v3-stick");
        base.style.left = `${e.clientX - r.left}px`;
        base.style.top = `${e.clientY - r.top}px`;
        $("v3-knob").style.transform = "translate(-50%, -50%)";
        base.hidden = false;
      } else if (look.id === null) {
        Object.assign(look, { id: e.pointerId, x: e.clientX, y: e.clientY });
      }
      e.preventDefault();
    } else if (canvas.requestPointerLock) {
      canvas.requestPointerLock();
      Object.assign(mouse, { down: true, x: e.clientX, y: e.clientY });   // fallback if lock is refused
    }
  }
  function onMove(e) {
    if (!w.on) return;
    if (e.pointerId === stick.id) {
      stick.dx = e.clientX - stick.x0;
      stick.dy = e.clientY - stick.y0;
      const m = Math.hypot(stick.dx, stick.dy), k = m > 50 ? 50 / m : 1;
      $("v3-knob").style.transform = `translate(calc(-50% + ${stick.dx * k}px), calc(-50% + ${stick.dy * k}px))`;
    } else if (e.pointerId === look.id) {
      turn(e.clientX - look.x, e.clientY - look.y, 0.005, true);
      look.x = e.clientX; look.y = e.clientY;
    } else if (mouse.down && document.pointerLockElement !== canvas && e.pointerType === "mouse") {
      turn(e.clientX - mouse.x, e.clientY - mouse.y, 0.004);
      mouse.x = e.clientX; mouse.y = e.clientY;
    }
  }
  function onUp(e) {
    if (e.pointerId === stick.id) { stick.id = null; stick.dx = stick.dy = 0; $("v3-stick").hidden = true; }
    if (e.pointerId === look.id) look.id = null;
    if (e.pointerType === "mouse") mouse.down = false;
  }

  addEventListener("keydown", onKeyDown);
  addEventListener("keyup", onKeyUp);
  canvas.addEventListener("pointerdown", onDown);
  addEventListener("pointermove", onMove);
  addEventListener("pointerup", onUp);
  addEventListener("pointercancel", onUp);
  document.addEventListener("mousemove", onLockedMove);
  $("v3-walk").onclick = () => (w.on ? w.exit() : w.enter());
  $("v3-walk-label").textContent = "Walk";
  return w;
}

// ---------- navigation: "Where to?", the route and its guidance ----------
const navEl = (id) => document.getElementById(id);
// ---------- the commute: one tap to go to work, or home ----------
// Which way you're going: home if you're at work (or it's afternoon or evening), to work if you're
// at home (or it's a weekday morning); the one that's set if only one is.
function commuteRole(mine, here) {
  const near = (r) => mine[r] && distLL([here.lon, here.lat], [mine[r].lon, mine[r].lat]) < 250;
  const now = new Date(), day = now.getDay(), h = now.getHours();
  let role = near("work") ? "home" : near("home") ? "work" : day >= 1 && day <= 5 && h >= 5 && h < 13 ? "work" : "home";
  if (!mine[role]) role = role === "home" ? "work" : "home";
  return mine[role] ? role : null;
}
const distLL = ([lon1, lat1], [lon2, lat2]) => {
  const k = Math.PI / 180, x = (lon2 - lon1) * k * Math.cos(((lat1 + lat2) / 2) * k), y = (lat2 - lat1) * k;
  return Math.hypot(x, y) * 6371000;
};
let commuteShown = -1;
function renderCommute(t = 0) {
  const btn = navEl("v3-commute");
  if (!btn || (t && t - commuteShown < 1)) return;
  commuteShown = t;
  const here = active?.nav?.here(), mine = getMyPlaces(window.__user || null);
  const role = here && commuteRole(mine, here);
  btn.hidden = !role;
  if (!role) return;
  btn.dataset.role = role;
  btn.querySelector("span").textContent = role === "home" ? "Go home" : "Go to work";
  btn.title = `${role === "home" ? "Go home" : "Go to work"}: ${mine[role].name ? `${mine[role].name}, ` : ""}${mine[role].address}`;
}
// The way to travel for the distance (as the crow flies): walk under about 1.2 km, cycle under
// 4 km, drive further. Already on the bike or in the car, you stay in it (unless a bike ride would be
// over 15 km).
function commuteMode(d) {
  const now = active?.walk?.on ? active.walk.travel() : null;
  if (now === "drive" || (now === "bike" && d < 15000)) return now;
  return d < 1200 ? "walk" : d < 4000 ? "bike" : "drive";
}
async function commute(role = navEl("v3-commute")?.dataset.role) {
  const a = active, mine = getMyPlaces(window.__user || null), dest = mine[role];
  if (!a?.nav || !dest) return;
  const other = mine[role === "home" ? "work" : "home"];
  const from = !a.walk.on && other ? [other.lon, other.lat] : null;
  const here = from ? { lon: from[0], lat: from[1] } : a.nav.here();
  const d = distLL([here.lon, here.lat], [dest.lon, dest.lat]);
  const used = a.setOff(commuteMode(d), from);
  hint(`${role === "home" ? "Heading home" : "Off to work"} ${used === "drive" ? "by car" : used === "bike" ? "by bike" : "on foot"}: ${fmtDist(d)} away`, 4000);
  await startNav({ name: role === "home" ? "home" : "work", detail: dest.address, lon: dest.lon, lat: dest.lat, commute: role });
}

async function startNav(dest) {
  const a = active;
  if (!a?.nav) return;
  if (!a.walk.on) a.startTravel("walk");             // start walking from the area's centre
  nav = { dest, travel: a.walk.travel(), route: null, along: 0, planning: false, plannedAt: -99, arrived: false, error: null, p: null };
  navEl("v3-where").hidden = true;
  navEl("v3-nav").hidden = false;
  await replan();
}
async function replan() {
  if (!nav || nav.planning || !active?.nav) return;
  nav.planning = true;
  renderNav();
  const h = active.nav.here(), travel = active.walk.travel(), mine = nav;
  try {
    const r = await planRoute([h.lon, h.lat], [nav.dest.lon, nav.dest.lat], travel);
    if (nav !== mine) return;
    Object.assign(nav, { route: r, travel, along: 0, error: null, arrived: r.distance < 20, bandAt: null });
    active?.nav?.show(r, nav.dest);
  } catch (err) {
    console.warn("route:", err);
    if (nav === mine) nav.error = "There's no route there by road or path.";
  } finally {
    if (nav === mine) { nav.planning = false; nav.plannedAt = performance.now() / 1000; renderNav(); }
  }
}
let navLast = 0;
// ---------- the place you're in, in the title (while travelling beyond the opened area) ----------
// Inside the area you opened, its own name and city. Out beyond it (the map streams on), the
// neighbourhood and city where you are, from OpenStreetMap's Nominatim reverse lookup: at most
// every 20 s and only after moving 300 m, as the service asks for light use.
let homeNames = { title: "", city: "" }, placeAt = null, placeWhen = -99, placeBusy = false;
function showPlace(title, city) {
  $("v3-title").textContent = title;
  $("v3-city").textContent = city && city !== title ? city : "";
}
function placeTick(t) {
  const a = active;
  if (!navEl("v3-where")?.hidden) renderCommute(t);
  if (a && !a.walk?.on && homeNames.title && $("v3-title").textContent !== homeNames.title) { showPlace(homeNames.title, homeNames.city); placeAt = null; }
  if (!a?.walk?.on || !a.nav || placeBusy) return;
  const h = a.nav.here();
  if (a.areaHas?.([h.x, h.y])) {
    if ($("v3-title").textContent !== homeNames.title) showPlace(homeNames.title, homeNames.city);
    placeAt = null;
    return;
  }
  if (t - placeWhen < 20 || (placeAt && Math.hypot(h.x - placeAt[0], h.y - placeAt[1]) < 300)) return;
  placeBusy = true;
  placeWhen = t;
  placeAt = [h.x, h.y];
  fetch(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=16&lat=${h.lat.toFixed(5)}&lon=${h.lon.toFixed(5)}`)
    .then((r) => (r.ok ? r.json() : null))
    .then((d) => {
      const ad = d?.address;
      if (!ad || active !== a || !a.walk.on) return;
      const city = ad.city || ad.town || ad.village || ad.municipality || ad.county || "";
      const title = ad.neighbourhood || ad.suburb || ad.quarter || ad.city_district || ad.hamlet || city || homeNames.title;
      showPlace(title, city);
    })
    .catch(() => {})
    .finally(() => { placeBusy = false; });
}

function navTick(t) {
  if (!nav || !active?.walk?.on || t - navLast < 0.3) return;
  navLast = t;
  if (active.walk.travel() !== nav.travel && !nav.planning) { replan(); return; }   // changed how you travel
  if (!nav.route) return;
  const h = active.nav.here();
  const p = progress(nav.route, [h.lon, h.lat], nav.along);
  // The band on the ground covers the stretch round you: redraw it as you go on.
  if (!nav.bandAt || Math.hypot(h.x - nav.bandAt[0], h.y - nav.bandAt[1]) > 300) { nav.bandAt = [h.x, h.y]; active.nav.show(nav.route, nav.dest); }
  nav.along = p.along;
  nav.p = p;
  const now = performance.now() / 1000;
  if (!nav.arrived && p.left < 20 && p.off < 35) nav.arrived = true;
  else if (!nav.arrived && p.off > (nav.travel === "drive" ? 45 : 30) && now - nav.plannedAt > 6) replan();   // off the route
  renderNav();
}
function renderNav() {
  if (!nav) return;
  const step = navEl("v3-nav-step"), meta = navEl("v3-nav-meta");
  navEl("v3-nav-skip").hidden = nav.arrived || (!nav.route && !nav.error);   // no route (another continent)? you can still skip
  if (nav.arrived) {
    step.textContent = nav.dest.commute === "home" ? "You're home" : nav.dest.commute === "work" ? "You've arrived at work"
      : `You've arrived at ${nav.dest.name}`;
    meta.textContent = "";
    return;
  }
  if (nav.error && !nav.route) { step.textContent = nav.error; meta.textContent = `${nav.dest.name} · Skip to go there`; return; }
  if (!nav.route || !nav.p) { step.textContent = nav.planning ? "Planning the route…" : "Starting…"; meta.textContent = nav.dest.name; return; }
  const { p, route } = nav;
  const pace = nav.travel === "drive" ? route.distance / Math.max(1, route.duration)
    : nav.travel === "bike" ? 4.5 * settings.bike : 1.4 * settings.walk;
  step.textContent = p.next.type === "arrive" ? `${fmtDist(p.toNext)} to ${nav.dest.name}` : `In ${fmtDist(p.toNext)}: ${p.next.text}`;
  meta.textContent = `${fmtDist(p.left)} · ${fmtTime(p.left / pace)} · to ${nav.dest.name}${nav.planning ? " · re-planning…" : ""}`;
}
function endNav() {
  nav = null;
  active?.nav?.show(null);
  if (navEl("v3-nav")) navEl("v3-nav").hidden = true;
  if (navEl("v3-where") && active) navEl("v3-where").hidden = false;
}
function setupNav() {
  const input = navEl("v3-where-input"), list = navEl("v3-where-results");
  if (!input) return;
  let results = [], token = 0, timer = null, lastOnline = null;
  const render = (items, note = "") => {
    results = items;
    list.replaceChildren(...items.map((r) => {
      const li = document.createElement("li");
      const b = document.createElement("b"), sp = document.createElement("span");
      b.textContent = r.name;
      sp.textContent = r.detail || "";
      li.append(b, sp);
      li.onpointerdown = (e) => { e.preventDefault(); pick(r); };
      return li;
    }));
    if (!items.length && note) { const li = document.createElement("li"); li.className = "note"; li.textContent = note; list.append(li); }
    list.hidden = !list.children.length;
  };
  const pick = (r) => {
    input.value = ""; render([]); input.blur();
    if (r.action === "places") dispatchEvent(new Event("open-places")); else if (r.commute) commute(r.commute); else startNav(r);
  };
  const search = async (online) => {
    const q = input.value.trim(), here = active?.nav?.here();
    if (q.length < 2 || !here) { render([]); return; }
    const t = ++token;
    if (online) render(results, "Searching…");
    const r = await findPlaces(q, [here.lon, here.lat], active.nav.places, online).catch(() => []);
    if (t === token) render(r, online ? "Nothing found nearby." : "");
  };
  input.addEventListener("input", () => { clearTimeout(timer); timer = setTimeout(() => (input.value.trim() ? search(false) : shortcuts()), 150); });
  // With nothing typed: Home and Work (My places), and a way to set them.
  const shortcuts = () => {
    const mine = getMyPlaces(window.__user || null);
    const items = ["home", "work"].filter((r) => mine[r]).map((r) => ({ name: r === "home" ? "Home" : "Work",
      detail: `${mine[r].name ? `${mine[r].name} · ` : ""}${mine[r].address}`, lon: mine[r].lon, lat: mine[r].lat, commute: r }));
    items.push({ name: mine.home || mine.work ? "Change home and work…" : "Set your home and work…", detail: "My places", action: "places" });
    render(items);
  };
  input.addEventListener("focus", () => { if (!input.value.trim()) shortcuts(); });
  navEl("v3-commute").onclick = () => commute();
  addEventListener("my-places", () => renderCommute());
  input.addEventListener("keydown", (e) => {
    e.stopPropagation();
    // Enter searches online; Enter again on the same words picks the first place found.
    if (e.key === "Enter") { e.preventDefault(); clearTimeout(timer); if (results.length && lastOnline === input.value.trim()) pick(results[0]); else { lastOnline = input.value.trim(); search(true); } }
    if (e.key === "Escape") { input.blur(); render([]); }
  });
  input.addEventListener("blur", () => setTimeout(() => render([]), 150));
  navEl("v3-nav-end").onclick = () => endNav();
  navEl("v3-nav-skip").onclick = () => {
    if (!nav || !active?.nav) return;
    if (!active.nav.skip(nav.dest)) hint("Couldn't open the place there.", 3000);
  };
}
setupNav();

// ---------- the walk / bike / car icons ----------
// Drag one onto the scene to start there; click one to start from the area's centre (or, while
// it's in use, to stop).
function setupTravelIcons() {
  $("v3-view").onclick = () => active?.walk?.toggleView();
  for (const btn of document.querySelectorAll("#v3-modes button[data-mode]")) {
    btn.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      const mode = btn.dataset.mode, x0 = e.clientX, y0 = e.clientY;
      let ghost = null;
      const move = (ev) => {
        if (!ghost && Math.hypot(ev.clientX - x0, ev.clientY - y0) > 6) {
          ghost = btn.cloneNode(true);
          ghost.removeAttribute("id");
          ghost.className = "v3-ghost";
          document.body.append(ghost);
        }
        if (ghost) { ghost.style.left = `${ev.clientX}px`; ghost.style.top = `${ev.clientY}px`; }
      };
      const up = (ev) => {
        removeEventListener("pointermove", move);
        removeEventListener("pointerup", up);
        removeEventListener("pointercancel", up);
        if (ghost) {
          ghost.remove();
          if (ev.type === "pointerup" && document.elementFromPoint(ev.clientX, ev.clientY)?.id === "v3-canvas") {
            active?.startTravel?.(mode, ev.clientX, ev.clientY);
          }
        } else if (ev.type === "pointerup") active?.startTravel?.(mode);
      };
      addEventListener("pointermove", move);
      addEventListener("pointerup", up);
      addEventListener("pointercancel", up);
    });
  }
}
setupTravelIcons();

// The settings panel, built from SETTINGS: sliders and switches that apply at once.
function setupSettings() {
  const panel = $("v3-settings"), list = $("v3-settings-list");
  if (!panel) return;
  const rows = SETTINGS.map((d) => {
    const row = document.createElement("label");
    row.className = d.toggle ? "toggle" : "";
    const name = document.createElement("span");
    name.textContent = d.label;
    const input = document.createElement("input");
    input.type = d.toggle ? "checkbox" : "range";
    if (!d.toggle) Object.assign(input, { min: d.min, max: d.max, step: d.step });
    const value = document.createElement("output");
    const sync = () => {
      if (d.toggle) input.checked = !!settings[d.key];
      else { input.value = settings[d.key]; value.textContent = d.show(+settings[d.key]); }
    };
    input.addEventListener("input", () => {
      settings[d.key] = d.toggle ? input.checked : +input.value;
      if (!d.toggle) value.textContent = d.show(settings[d.key]);
      saveSettings();
      active?.walk?.retune?.();
      active?.sky?.refresh();
    });
    if (d.toggle) row.append(input, name); else row.append(name, value, input);
    list.append(row);
    return sync;
  });
  const syncAll = () => rows.forEach((f) => f());
  syncAll();
  const showPanel = (on) => { panel.hidden = !on; $("view3d").classList.toggle("settings-open", on); if (on) syncAll(); };
  $("v3-settings-open").onclick = () => showPanel(panel.hidden);
  $("v3-settings-close").onclick = () => showPanel(false);
  $("v3-settings-reset").onclick = () => {
    for (const d of SETTINGS) settings[d.key] = d.def;
    saveSettings();
    syncAll();
    active?.walk?.retune?.();
    active?.sky?.refresh();
  };
}
setupSettings();

// ---------- minimap (walk mode) ----------
// Map of the 100 m around the walker (the area's floor map, outline and buildings) that turns
// with them: the way they face is always up, and an "N" on the rim shows where north is.
const MINI_RADIUS = 100;   // metres from the player to the minimap's edge

function makeMinimap({ mapImage, texBounds, areaLocal, nbLocal, footprints }) {
  const canvas = $("v3-mini");
  const ctx = canvas.getContext("2d");
  // Paths in local metres, with y flipped to the canvas convention (north = up = -y).
  const ringTo = (path, ring) => {
    ring.forEach(([x, y], i) => (i ? path.lineTo(x, -y) : path.moveTo(x, -y)));
    path.closePath();
  };
  const areaPath = new Path2D();
  for (const poly of areaLocal) for (const ring of poly) ringTo(areaPath, ring);
  const nbPath = new Path2D();   // neighbouring areas you can walk on into
  for (const n of nbLocal) for (const poly of n.polys) for (const ring of poly) ringTo(nbPath, ring);
  const bldPath = new Path2D();
  for (const ring of footprints) ringTo(bldPath, ring);
  const [tx0, ty0, tx1, ty1] = texBounds;

  let size = 0, dpr = 1, last = "";
  let routePath = null, dest = null;     // navigation: the route (local metres) and destination
  const chunkMaps = new Map();           // streamed chunks: their map pictures and buildings
  function layout() {
    dpr = Math.min(devicePixelRatio || 1, 2);
    const s = Math.round((canvas.clientWidth || 170) * dpr);
    if (s !== size) { size = canvas.width = canvas.height = s; last = ""; }
  }

  return {
    show() { canvas.hidden = false; layout(); last = ""; },
    addChunk(id, image, [x0, y0, x1, y1], rings) {
      const bld = new Path2D();
      for (const ring of rings) ringTo(bld, ring);
      // A small copy of the chunk's map is plenty for the minimap, and quick to draw every frame.
      const thumb = document.createElement("canvas");
      thumb.width = thumb.height = 256;
      const g = thumb.getContext("2d");
      g.imageSmoothingQuality = "high";
      g.drawImage(image, 0, 0, 256, 256);
      chunkMaps.set(id, { image: thumb, box: [x0, y0, x1, y1], bld });
      last = "";
    },
    removeChunk(id) { chunkMaps.delete(id); last = ""; },
    setRoute(pts, to) {
      routePath = null;
      if (pts?.length > 1) {
        routePath = new Path2D();
        pts.forEach(([x, y], i) => (i ? routePath.lineTo(x, -y) : routePath.moveTo(x, -y)));
      }
      dest = to;
      last = "";
    },
    hide() { canvas.hidden = true; },
    draw(pos, yaw) {
      if (canvas.hidden) return;
      layout();
      const key = `${pos[0].toFixed(2)},${pos[1].toFixed(2)},${yaw.toFixed(3)},${size}`;
      if (key === last) return;           // only redraw when you've moved or turned
      last = key;
      const c = size / 2, k = c / MINI_RADIUS;   // pixels per metre

      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, size, size);
      ctx.save();
      ctx.beginPath();
      ctx.arc(c, c, c, 0, Math.PI * 2);
      ctx.clip();                                  // round window onto the map
      ctx.fillStyle = "#e9e6df";                   // outside the area
      ctx.fillRect(0, 0, size, size);

      // Facing direction on a north-up canvas: local forward (-sin yaw, cos yaw) is (-sin yaw, -cos yaw)
      // there. Turn the map so that direction points straight up.
      const heading = Math.atan2(-Math.cos(yaw), -Math.sin(yaw));
      const turnBy = -Math.PI / 2 - heading;

      // Metres -> pixels: player at the centre, map turned to the player's heading.
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.translate(c, c);
      ctx.rotate(turnBy);
      ctx.scale(k, k);
      ctx.translate(-pos[0], pos[1]);
      ctx.fillStyle = "#d3ccbf";
      ctx.fill(nbPath, "evenodd");
      // Streamed chunks round the area (the area's own map goes on top).
      for (const { image, box: [cx0, cy0, cx1, cy1], bld } of chunkMaps.values()) {
        if (Math.max(Math.abs((cx0 + cx1) / 2 - pos[0]), Math.abs((cy0 + cy1) / 2 - pos[1])) > MINI_RADIUS * 1.6 + (cx1 - cx0)) continue;
        ctx.drawImage(image, cx0, -cy1, cx1 - cx0, cy1 - cy0);
        ctx.fillStyle = "#a99c88";
        ctx.fill(bld);
      }
      ctx.strokeStyle = "#8a8274";
      ctx.lineWidth = (1 * dpr) / k;
      ctx.stroke(nbPath);
      ctx.save();
      ctx.clip(areaPath, "evenodd");
      ctx.drawImage(mapImage, tx0, -ty1, tx1 - tx0, ty1 - ty0);
      ctx.fillStyle = "#a99c88";
      ctx.fill(bldPath);
      ctx.restore();
      ctx.strokeStyle = "#1f1d1a";
      ctx.lineWidth = (2 * dpr) / k;
      ctx.stroke(areaPath);
      // The route to follow, and the destination.
      if (routePath) {
        ctx.lineCap = ctx.lineJoin = "round";
        ctx.strokeStyle = "#ffffff";
        ctx.lineWidth = (7 * dpr) / k;
        ctx.stroke(routePath);
        ctx.strokeStyle = "#2f7de1";
        ctx.lineWidth = (4.5 * dpr) / k;
        ctx.stroke(routePath);
      }
      if (dest) {
        ctx.fillStyle = "#2f7de1";
        ctx.strokeStyle = "#ffffff";
        ctx.lineWidth = (2 * dpr) / k;
        ctx.beginPath();
        ctx.arc(dest[0], -dest[1], (7 * dpr) / k, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
      ctx.restore();
      // A destination beyond the edge: an arrow on the rim pointing to it.
      if (dest && Math.hypot(dest[0] - pos[0], dest[1] - pos[1]) > MINI_RADIUS * 0.92) {
        const a = Math.atan2(-(dest[1] - pos[1]), dest[0] - pos[0]) + turnBy, r = c - 12 * dpr;
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.translate(c + r * Math.cos(a), c + r * Math.sin(a));
        ctx.rotate(a);
        ctx.fillStyle = "#2f7de1";
        ctx.strokeStyle = "#ffffff";
        ctx.lineWidth = 1.5 * dpr;
        ctx.beginPath();
        ctx.moveTo(8 * dpr, 0); ctx.lineTo(-6 * dpr, -7 * dpr); ctx.lineTo(-3 * dpr, 0); ctx.lineTo(-6 * dpr, 7 * dpr);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
      }

      // North marker on the rim, turning with the map.
      const north = -Math.PI / 2 + turnBy, rn = c - 11 * dpr;
      const nx = c + rn * Math.cos(north), ny = c + rn * Math.sin(north);
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.fillStyle = "#1f1d1a";
      ctx.beginPath();
      ctx.arc(nx, ny, 8 * dpr, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "#ffffff";
      ctx.font = `bold ${10 * dpr}px "Segoe UI", system-ui, sans-serif`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText("N", nx, ny + 0.5 * dpr);

      // The player: view cone and arrow, always pointing up.
      ctx.translate(c, c);
      ctx.rotate(-Math.PI / 2);
      ctx.fillStyle = "rgba(194, 65, 12, 0.2)";
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.arc(0, 0, c * 0.55, -0.6, 0.6);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = "#c2410c";
      ctx.strokeStyle = "#ffffff";
      ctx.lineWidth = 1.5 * dpr;
      ctx.beginPath();
      ctx.moveTo(10 * dpr, 0);
      ctx.lineTo(-7 * dpr, 7 * dpr);
      ctx.lineTo(-3 * dpr, 0);
      ctx.lineTo(-7 * dpr, -7 * dpr);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
    },
  };
}