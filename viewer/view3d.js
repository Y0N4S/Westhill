// 3D view of one area (a neighbourhood or postal code): the street map of that area is
// rendered off-screen and laid on the floor, cut to the area's shape, and the area's
// buildings are extruded from the same map data. Nothing outside the area is used.
// Two ways to look around: an overview (drag / turn / zoom) and a first-person walk.
import * as THREE from "three";
import { MapControls } from "./lib/three/MapControls.js";
import { mergeGeometries } from "./lib/three/BufferGeometryUtils.js";
import * as maplibregl from "./lib/maplibre-gl.mjs";

const R = 6378137;                 // Web Mercator earth radius (metres)
const TEX_MAX = 2048;              // floor texture size (longest side, pixels)
const MAX_BUILDINGS = 20000;
const EYE = 1.7;                   // first-person eye height (metres)
const WALK = 1.6, RUN = 6;         // metres per second
const $ = (id) => document.getElementById(id);

let active = null;  // { token, dispose, walk } while the 3D view is open

// resume: a saved state from get3DState() to restore (e.g. after logging back in).
// onChange: called when the view's mode changes, so the caller can save it.
export async function open3D({ area, title, style, addresses = [], resume = null, onChange = () => {} }) {
  close3D();
  $("v3-title").textContent = title;
  $("v3-status").textContent = "Building 3D view…";
  $("v3-status").hidden = false;
  $("v3-hint").hidden = true;
  $("v3-walk").hidden = true;
  $("v3-canvas").style.visibility = "hidden";   // never show the previous area while this one builds
  $("view3d").hidden = false;
  const token = {};
  active = { token, dispose() {} };

  try {
    const { canvas: mapImage, bounds, buildings, roads } = await renderArea(area, style);
    if (active?.token !== token) return;                       // closed while loading
    buildScene({ area, mapImage, bounds, buildings, roads, addresses, token, onChange });
    $("v3-status").hidden = true;
    $("v3-walk").hidden = false;
    if (resume?.mode === "walk") active.walk.enter(resume);
    else if (resume?.mode === "overview") active.setOverview(resume);
    else hint("Drag to move · two fingers or right-drag to turn · pinch or scroll to zoom");
    onChange();
  } catch (err) {
    console.error(err);
    $("v3-status").textContent = "Couldn't build the 3D view for this area.";
  }
}

export function close3D() {
  if (!active) return;
  active.dispose();
  active = null;
  $("v3-canvas").style.visibility = "hidden";
  $("v3-walk").hidden = true;
  $("v3-stick").hidden = true;
  $("v3-mini").hidden = true;
  $("view3d").hidden = true;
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
  return ([lon, lat]) => [(mercX(lon) - cx) * k, (mercY(lat) - cy) * k];
}

const polygonsOf = (g) => (g.type === "Polygon" ? [g.coordinates] : g.type === "MultiPolygon" ? g.coordinates : []);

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

  // The floor is only the ground: flat building outlines and floating labels are left out,
  // because the 3D buildings stand in their place. Street names stay.
  const floorStyle = JSON.parse(JSON.stringify(style));
  for (const layer of floorStyle.layers) {
    if (["building", "place-major", "place-minor", "poi", "housenumber"].includes(layer.id)) {
      layer.layout = { ...layer.layout, visibility: "none" };
    }
  }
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
    const copy = document.createElement("canvas");
    copy.width = width;
    copy.height = height;
    copy.getContext("2d").drawImage(m.getCanvas(), 0, 0, width, height);
    const b = m.getBounds();
    // The building layer is hidden on the floor but its data is still in the loaded tiles.
    const buildings = m.querySourceFeatures("osm", { sourceLayer: "building" });
    const roads = m.querySourceFeatures("osm", { sourceLayer: "transportation" })
      .filter((f) => ["motorway", "trunk", "primary", "secondary", "tertiary", "minor", "service", "path"].includes(f.properties.class)
        && f.properties.brunnel !== "tunnel");
    return { canvas: copy, bounds: [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()], buildings, roads };
  } finally {
    m.remove();
    box.remove();
  }
}

// ---------- step 2: the 3D scene ----------
const toLocalRing = (ring, project) => ring.map((c) => project(c));
function shapeFrom(localPolygon) {
  const toVecs = (ring) => ring.slice(0, -1).map(([x, y]) => new THREE.Vector2(x, y));
  const shape = new THREE.Shape(toVecs(localPolygon[0]));
  for (const hole of localPolygon.slice(1)) shape.holes.push(new THREE.Path(toVecs(hole)));
  return shape;
}

function buildScene({ area, mapImage, bounds, buildings, roads, addresses, token, onChange }) {
  const project = makeProjection(area);
  const areaPolys = polygonsOf(area.geometry);
  const areaLocal = areaPolys.map((p) => p.map((ring) => toLocalRing(ring, project)));
  const canvas = $("v3-canvas");
  // Logarithmic depth keeps the floor, slab and building bases from flickering against each other.
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, logarithmicDepthBuffer: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  const scene = new THREE.Scene();
  scene.background = new THREE.Color("#dde7ef");

  const [x0, y0] = project([area.properties.bbox[0], area.properties.bbox[1]]);
  const [x1, y1] = project([area.properties.bbox[2], area.properties.bbox[3]]);
  const size = Math.max(x1 - x0, y1 - y0, 60);
  scene.fog = new THREE.Fog("#dde7ef", size * 2.5, size * 6);

  // Soft sky light plus a low sun from the south-west, so walls facing different ways shade differently.
  scene.add(new THREE.HemisphereLight("#eef4ff", "#9c8f7d", 0.9));
  const sun = new THREE.DirectionalLight("#fff4e0", 2.6);
  sun.position.set(-size * 0.8, size * 0.9, size * 0.6);
  scene.add(sun);

  const disposables = [];
  const keep = (x) => { disposables.push(x); return x; };

  // Floor: the area's shape, textured with its street map.
  const texture = keep(new THREE.CanvasTexture(mapImage));
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = renderer.capabilities.getMaxAnisotropy();
  const shapes = areaLocal.map(shapeFrom);
  const floorGeo = keep(new THREE.ShapeGeometry(shapes));
  const [tx0, ty0] = project([bounds[0], bounds[1]]);
  const [tx1, ty1] = project([bounds[2], bounds[3]]);
  const pos = floorGeo.attributes.position, uv = floorGeo.attributes.uv;
  for (let i = 0; i < pos.count; i++) {
    uv.setXY(i, (pos.getX(i) - tx0) / (tx1 - tx0), (pos.getY(i) - ty0) / (ty1 - ty0));
  }
  floorGeo.rotateX(-Math.PI / 2);
  scene.add(new THREE.Mesh(floorGeo, keep(new THREE.MeshBasicMaterial({ map: texture }))));

  // Slab under the floor, so the area reads as a solid tile. Its top sits clearly below the floor.
  const depth = Math.max(4, size * 0.02);
  const slabGeo = keep(new THREE.ExtrudeGeometry(shapes, { depth, bevelEnabled: false }));
  slabGeo.rotateX(-Math.PI / 2);
  slabGeo.translate(0, -depth - 0.3, 0);
  scene.add(new THREE.Mesh(slabGeo, keep(new THREE.MeshLambertMaterial({ color: "#cdc3b4" }))));

  // Buildings inside the area, extruded to their mapped heights. Footprints are kept for walking collisions.
  const seen = new Set(), parts = [], footprints = [];
  for (const f of buildings) {
    if (parts.length >= MAX_BUILDINGS) break;
    const top = Number(f.properties.render_height) || 8;
    const bottom = Number(f.properties.render_min_height) || 0;
    if (top <= bottom) continue;
    for (const poly of polygonsOf(f.geometry)) {
      const ring = poly[0];
      if (ring.length < 4 || !insideArea(ring[0], areaPolys)) continue;
      const key = `${ring[0][0].toFixed(6)},${ring[0][1].toFixed(6)},${ring.length},${top}`;
      if (seen.has(key)) continue;  // the same building can come from neighbouring tiles
      seen.add(key);
      const local = poly.map((r) => toLocalRing(r, project));
      const g = new THREE.ExtrudeGeometry(shapeFrom(local), { depth: top - bottom, bevelEnabled: false });
      g.rotateX(-Math.PI / 2);
      g.translate(0, bottom + 0.02, 0);
      parts.push(g);
      if (bottom < EYE) footprints.push(local[0]);   // raised parts (bridges, overhangs) can be walked under
    }
  }
  if (parts.length) {
    const merged = keep(mergeGeometries(parts, false));
    parts.forEach((g) => g.dispose());
    scene.add(new THREE.Mesh(merged, keep(new THREE.MeshLambertMaterial({ color: "#e4dccf" }))));
  }

  // Address pins (postal-code level).
  if (addresses.length) {
    const pinGeo = keep(new THREE.CylinderGeometry(1.6, 0.4, 10, 8));
    pinGeo.translate(0, 5, 0);
    const pins = new THREE.InstancedMesh(pinGeo, keep(new THREE.MeshLambertMaterial({ color: "#c2410c" })), addresses.length);
    const mtx = new THREE.Matrix4();
    addresses.forEach(([lon, lat], i) => {
      const [x, y] = project([lon, lat]);
      pins.setMatrixAt(i, mtx.makeTranslation(x, 0, -y));
    });
    scene.add(pins);
  }

  // Overview camera: drag to move, two fingers / right-drag to turn, pinch / scroll to zoom.
  const camera = new THREE.PerspectiveCamera(50, 1, 0.1, size * 20);
  const overviewPos = new THREE.Vector3(0, size * 0.55, size * 0.75);
  camera.position.copy(overviewPos);
  const controls = new MapControls(camera, canvas);
  controls.target.set(0, 0, 0);
  controls.enableDamping = true;
  controls.maxPolarAngle = Math.PI / 2 - 0.08;
  controls.minDistance = 15;
  controls.maxDistance = size * 3;
  controls.listenToKeyEvents(window);

  // Road centre lines inside the area (local metres), so walking can start on a street.
  const roadLines = [];
  for (const f of roads) {
    const g = f.geometry;
    const lines = g.type === "LineString" ? [g.coordinates] : g.type === "MultiLineString" ? g.coordinates : [];
    for (const line of lines) if (line.length > 1) roadLines.push(line.map((c) => project(c)));
  }
  const minimap = makeMinimap({ mapImage, texBounds: [tx0, ty0, tx1, ty1], areaLocal, footprints });
  const walk = makeWalker({ camera, canvas, controls, areaLocal, footprints, roadLines, overviewPos, minimap, onChange });
  active.walk = walk;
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
  let frame = 0, shown = false;
  const tick = () => {
    frame = requestAnimationFrame(tick);
    const dt = Math.min(clock.getDelta(), 0.1);
    if (walk.on) { walk.update(dt); minimap.draw(walk.pos, walk.yaw()); } else controls.update();
    renderer.render(scene, camera);
    if (!shown) { shown = true; canvas.style.visibility = "visible"; }   // first frame of the new area
  };
  tick();

  if (active?.token !== token) { cancelAnimationFrame(frame); return; }
  active.dispose = () => {
    cancelAnimationFrame(frame);
    walk.dispose();
    removeEventListener("resize", resize);
    controls.stopListenToKeyEvents?.();
    controls.dispose();
    disposables.forEach((d) => d.dispose());
    renderer.dispose();
  };
}

// ---------- first-person walking ----------
// Desktop: click to look with the mouse, WASD / arrows to walk, Shift to run, Esc to stop.
// Phone: left thumb walks (joystick), right thumb looks around.
// You stay on the area's floor and can't walk through buildings.
function makeWalker({ camera, canvas, controls, areaLocal, footprints, roadLines, overviewPos, minimap, onChange }) {
  // Grid index of building footprints for quick collision checks.
  const CELL = 20, grid = new Map();
  const cellKey = (cx, cy) => `${cx},${cy}`;
  footprints.forEach((ring, i) => {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const [x, y] of ring) { minX = Math.min(minX, x); minY = Math.min(minY, y); maxX = Math.max(maxX, x); maxY = Math.max(maxY, y); }
    for (let cx = Math.floor(minX / CELL); cx <= Math.floor(maxX / CELL); cx++) {
      for (let cy = Math.floor(minY / CELL); cy <= Math.floor(maxY / CELL); cy++) {
        const k = cellKey(cx, cy);
        if (!grid.has(k)) grid.set(k, []);
        grid.get(k).push(i);
      }
    }
  });
  const inBuilding = (p) => (grid.get(cellKey(Math.floor(p[0] / CELL), Math.floor(p[1] / CELL))) || [])
    .some((i) => insideRing(p, footprints[i]));
  const free = (p) => insideArea(p, areaLocal) && !inBuilding(p);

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
  const pos = [0, 0];                       // local metres (x east, y north)
  const keys = new Set();
  const stick = { id: null, x0: 0, y0: 0, dx: 0, dy: 0 };
  const look = { id: null, x: 0, y: 0 };
  const mouse = { down: false, x: 0, y: 0 };
  const w = {
    on: false,
    pos,
    yaw: () => yaw,
    state: () => ({ mode: "walk", x: Math.round(pos[0] * 10) / 10, y: Math.round(pos[1] * 10) / 10,
      yaw: Math.round(yaw * 1000) / 1000, pitch: Math.round(pitch * 1000) / 1000 }),
    // at: a saved walk state to continue from; otherwise start at the area's centre.
    enter(at = null) {
      if (at && Number.isFinite(at.x) && Number.isFinite(at.y) && free([at.x, at.y])) {
        pos[0] = at.x; pos[1] = at.y;
        yaw = at.yaw || 0; pitch = at.pitch || 0;
      } else {
        const s = spawn();
        pos[0] = s.p[0]; pos[1] = s.p[1];
        yaw = s.yaw; pitch = 0;
      }
      controls.enabled = false;
      camera.fov = 70;
      camera.updateProjectionMatrix();
      w.on = true;
      place();
      $("v3-walk-label").textContent = "Stop walking";
      minimap.show();
      const touch = matchMedia("(pointer: coarse)").matches;
      hint(touch ? "Left thumb to walk · right thumb to look around"
        : "Click to look with the mouse · WASD or arrows to walk · Shift to run · Esc to stop", 8000);
      onChange();
    },
    exit() {
      w.on = false;
      if (document.pointerLockElement === canvas) document.exitPointerLock();
      keys.clear();
      stick.id = look.id = null;
      $("v3-stick").hidden = true;
      camera.fov = 50;
      camera.updateProjectionMatrix();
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
      let speed = keys.has("ShiftLeft") || keys.has("ShiftRight") ? RUN : WALK;
      if (stick.id !== null) {
        const r = 50, mag = Math.min(1, Math.hypot(stick.dx, stick.dy) / r);
        if (mag > 0.1) {
          const ang = Math.atan2(stick.dx, -stick.dy);
          f = Math.cos(ang); s = Math.sin(ang);
          speed = WALK + (RUN - WALK) * Math.max(0, (mag - 0.6) / 0.4);   // push further to run
        }
      }
      const len = Math.hypot(f, s);
      if (len > 0) {
        f /= len; s /= len;
        // Facing direction on the ground: yaw 0 = north (+y local).
        const dx = (Math.sin(-yaw) * f + Math.cos(yaw) * s) * speed * dt;
        const dy = (Math.cos(yaw) * f + Math.sin(yaw) * s) * speed * dt;
        // Slide along walls: try both axes, then each one alone.
        if (free([pos[0] + dx, pos[1] + dy])) { pos[0] += dx; pos[1] += dy; }
        else if (free([pos[0] + dx, pos[1]])) pos[0] += dx;
        else if (free([pos[0], pos[1] + dy])) pos[1] += dy;
      }
      place();
    },
    dispose() {
      removeEventListener("keydown", onKeyDown);
      removeEventListener("keyup", onKeyUp);
      canvas.removeEventListener("pointerdown", onDown);
      removeEventListener("pointermove", onMove);
      removeEventListener("pointerup", onUp);
      removeEventListener("pointercancel", onUp);
      document.removeEventListener("mousemove", onLockedMove);
      $("v3-walk").onclick = null;
      if (document.pointerLockElement === canvas) document.exitPointerLock();
    },
  };

  function place() {
    camera.position.set(pos[0], EYE, -pos[1]);
    camera.rotation.set(pitch, yaw, 0, "YXZ");
  }
  function turn(dx, dy, k) {
    yaw -= dx * k;
    pitch = Math.max(-1.4, Math.min(1.4, pitch - dy * k));
  }

  const onKeyDown = (e) => { if (w.on) { keys.add(e.code); if (e.code.startsWith("Arrow")) e.preventDefault(); } };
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
      turn(e.clientX - look.x, e.clientY - look.y, 0.005);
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

// ---------- minimap (walk mode) ----------
// Map of the 100 m around the walker (the area's floor map, outline and buildings) that turns
// with them: the way they face is always up, and an "N" on the rim shows where north is.
const MINI_RADIUS = 100;   // metres from the player to the minimap's edge

function makeMinimap({ mapImage, texBounds, areaLocal, footprints }) {
  const canvas = $("v3-mini");
  const ctx = canvas.getContext("2d");
  // Paths in local metres, with y flipped to the canvas convention (north = up = -y).
  const ringTo = (path, ring) => {
    ring.forEach(([x, y], i) => (i ? path.lineTo(x, -y) : path.moveTo(x, -y)));
    path.closePath();
  };
  const areaPath = new Path2D();
  for (const poly of areaLocal) for (const ring of poly) ringTo(areaPath, ring);
  const bldPath = new Path2D();
  for (const ring of footprints) ringTo(bldPath, ring);
  const [tx0, ty0, tx1, ty1] = texBounds;

  let size = 0, dpr = 1, last = "";
  function layout() {
    dpr = Math.min(devicePixelRatio || 1, 2);
    const s = Math.round((canvas.clientWidth || 170) * dpr);
    if (s !== size) { size = canvas.width = canvas.height = s; last = ""; }
  }

  return {
    show() { canvas.hidden = false; layout(); last = ""; },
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
      ctx.save();
      ctx.clip(areaPath, "evenodd");
      ctx.drawImage(mapImage, tx0, -ty1, tx1 - tx0, ty1 - ty0);
      ctx.fillStyle = "#a99c88";
      ctx.fill(bldPath);
      ctx.restore();
      ctx.strokeStyle = "#1f1d1a";
      ctx.lineWidth = (2 * dpr) / k;
      ctx.stroke(areaPath);
      ctx.restore();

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