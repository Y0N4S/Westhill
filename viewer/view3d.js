// 3D view of one area (a neighbourhood or postal code): the street map of that area is
// rendered off-screen and laid on the floor, cut to the area's shape, and the area's
// buildings are extruded from the same map data. Nothing outside the area is used.
import * as THREE from "three";
import { MapControls } from "./lib/three/MapControls.js";
import { mergeGeometries } from "./lib/three/BufferGeometryUtils.js";
import * as maplibregl from "./lib/maplibre-gl.mjs";

const R = 6378137;                 // Web Mercator earth radius (metres)
const TEX_MAX = 2048;              // floor texture size (longest side, pixels)
const MAX_BUILDINGS = 20000;
const $ = (id) => document.getElementById(id);

let active = null;  // { renderer, frame, dispose } while the 3D view is open

export async function open3D({ area, title, style, addresses = [] }) {
  close3D();
  const overlay = $("view3d");
  $("v3-title").textContent = title;
  $("v3-status").textContent = "Building 3D view…";
  $("v3-status").hidden = false;
  $("v3-hint").hidden = true;
  overlay.hidden = false;
  const token = {};
  active = { token, dispose() {} };

  try {
    const { canvas: mapImage, bounds, buildings } = await renderArea(area, style);
    if (active?.token !== token) return;                       // closed while loading
    buildScene({ area, mapImage, bounds, buildings, addresses, token });
    $("v3-status").hidden = true;
    $("v3-hint").hidden = false;
    setTimeout(() => { $("v3-hint").hidden = true; }, 6000);
  } catch (err) {
    console.error(err);
    $("v3-status").textContent = "Couldn't build the 3D view for this area.";
  }
}

export function close3D() {
  if (!active) return;
  active.dispose();
  active = null;
  $("view3d").hidden = true;
}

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

  const floorStyle = JSON.parse(JSON.stringify(style));
  for (const layer of floorStyle.layers) {
    // Labels for places would float in the wrong spots once buildings stand up; streets keep theirs.
    if (["place-major", "place-minor", "poi", "housenumber"].includes(layer.id)) layer.layout = { ...layer.layout, visibility: "none" };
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
    const buildings = m.querySourceFeatures("osm", { sourceLayer: "building" });
    return { canvas: copy, bounds: [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()], buildings };
  } finally {
    m.remove();
    box.remove();
  }
}

// ---------- step 2: the 3D scene ----------
function shapeFrom(polygon, project) {
  const toVecs = (ring) => ring.slice(0, -1).map((c) => new THREE.Vector2(...project(c)));
  const shape = new THREE.Shape(toVecs(polygon[0]));
  for (const hole of polygon.slice(1)) shape.holes.push(new THREE.Path(toVecs(hole)));
  return shape;
}

function buildScene({ area, mapImage, bounds, buildings, addresses, token }) {
  const project = makeProjection(area);
  const areaPolys = polygonsOf(area.geometry);
  const canvas = $("v3-canvas");
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  const scene = new THREE.Scene();
  scene.background = new THREE.Color("#dde7ef");

  // Size of the area, for camera distances and fog.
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
  const shapes = areaPolys.map((p) => shapeFrom(p, project));
  const floorGeo = keep(new THREE.ShapeGeometry(shapes));
  const [tx0, ty0] = project([bounds[0], bounds[1]]);
  const [tx1, ty1] = project([bounds[2], bounds[3]]);
  const pos = floorGeo.attributes.position, uv = floorGeo.attributes.uv;
  for (let i = 0; i < pos.count; i++) {
    uv.setXY(i, (pos.getX(i) - tx0) / (tx1 - tx0), (pos.getY(i) - ty0) / (ty1 - ty0));
  }
  floorGeo.rotateX(-Math.PI / 2);
  scene.add(new THREE.Mesh(floorGeo, keep(new THREE.MeshBasicMaterial({ map: texture }))));

  // Slab under the floor, so the area reads as a solid tile.
  const depth = Math.max(4, size * 0.02);
  const slabGeo = keep(new THREE.ExtrudeGeometry(shapes, { depth, bevelEnabled: false }));
  slabGeo.rotateX(-Math.PI / 2);
  slabGeo.translate(0, -depth - 0.05, 0);
  scene.add(new THREE.Mesh(slabGeo, keep(new THREE.MeshLambertMaterial({ color: "#cdc3b4" }))));

  // Buildings inside the area, extruded to their mapped heights.
  const seen = new Set(), parts = [];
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
      const g = new THREE.ExtrudeGeometry(shapeFrom(poly, project), { depth: top - bottom, bevelEnabled: false });
      g.rotateX(-Math.PI / 2);
      g.translate(0, bottom + 0.05, 0);
      parts.push(g);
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

  // Camera and controls: drag to move, two fingers / right-drag to turn, pinch / scroll to zoom.
  const camera = new THREE.PerspectiveCamera(50, 1, 1, size * 20);
  camera.position.set(0, size * 0.55, size * 0.75);
  const controls = new MapControls(camera, canvas);
  controls.target.set(0, 0, 0);
  controls.enableDamping = true;
  controls.maxPolarAngle = Math.PI / 2 - 0.08;
  controls.minDistance = 15;
  controls.maxDistance = size * 3;
  controls.listenToKeyEvents(window);

  const resize = () => {
    const { clientWidth: w, clientHeight: h } = canvas;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  };
  addEventListener("resize", resize);
  resize();

  let frame = 0;
  const tick = () => {
    frame = requestAnimationFrame(tick);
    controls.update();
    renderer.render(scene, camera);
  };
  tick();

  if (active?.token !== token) { cancelAnimationFrame(frame); return; }
  active.dispose = () => {
    cancelAnimationFrame(frame);
    removeEventListener("resize", resize);
    controls.stopListenToKeyEvents?.();
    controls.dispose();
    disposables.forEach((d) => d.dispose());
    renderer.dispose();
  };
}
