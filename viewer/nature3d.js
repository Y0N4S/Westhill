// Trees, shrubs, grass and flowers in the 3D view, placed where the street-map tiles mark green
// areas, and street trees along streets with sidewalks:
//   woods and forests      dense trees, a few shrubs
//   parks, gardens, ...    scattered trees, grass and flowers
//   scrub, heath           shrubs and grass
//   lawns, meadows, ...    grass (and flowers in meadows)
// Which plants grow depends on the biome, from the region and latitude: spruce, pine and birch in
// the north; oak, maple, ash and plane trees in temperate places; umbrella pines, cypresses and
// olives round the Mediterranean; date palms in dry countries; acacias and eucalyptus in East
// Africa's highlands; tropical shade trees and palms near the equator; eucalyptus in Australia.
// Every plant is grown from its species' parameters (flora3d.js); each species has a few variants
// placed many times. Nearby plants are drawn in full, far ones as simple shapes (refreshed as the
// camera moves). Everything moves in the wind. Positions come from a seeded random sequence per
// area, so everyone sees the same plants. The map has no individual trees: they're representative.
import * as THREE from "three";
import { growSpecies, grassClump, flowerClump, windMaterial } from "./flora3d.js";

// Per kind of area: square metres per tree / shrub / grass clump / flower clump (0 = none), and
// which species mix it uses.
const KINDS = {
  wood:   { tree: 45, shrub: 400, grass: 0, flower: 0, mix: "forest" },
  forest: { tree: 45, shrub: 400, grass: 0, flower: 0, mix: "forest" },
  scrub:  { tree: 0, shrub: 30, grass: 40, flower: 0, mix: "park" },
  heath:  { tree: 0, shrub: 60, grass: 30, flower: 300, mix: "park" },
  shrubbery: { tree: 0, shrub: 25, grass: 0, flower: 0, mix: "park" },
  park:   { tree: 350, shrub: 900, grass: 14, flower: 250, mix: "park" },
  recreation_ground: { tree: 600, shrub: 0, grass: 14, flower: 0, mix: "park" },
  garden: { tree: 500, shrub: 120, grass: 18, flower: 60, mix: "park" },
  grass:  { tree: 0, shrub: 0, grass: 14, flower: 400, mix: "park" },
  grassland: { tree: 0, shrub: 0, grass: 12, flower: 200, mix: "park" },
  meadow: { tree: 0, shrub: 0, grass: 12, flower: 60, mix: "park" },
  golf_course: { tree: 900, shrub: 0, grass: 20, flower: 0, mix: "park" },
  cemetery: { tree: 400, shrub: 300, grass: 18, flower: 300, mix: "park" },
  village_green: { tree: 600, shrub: 0, grass: 14, flower: 300, mix: "park" },
};
const MAX = { tree: 15000, shrub: 6000, grass: 60000, flower: 8000 };
const NEAR = 110;          // plants within this distance (m) of the camera are drawn in full
const VARIANTS = 3;        // grown versions per species

// Grown plants, grass and flower shapes and their wind materials are shared by every area and
// map chunk (growing them is the slow part): made once, kept for as long as the page is open.
const shared = { species: new Map(), time: { uTime: { value: 0 } }, solid: null, twoSided: null, grass: null, flowers: null };
function sharedParts() {
  if (!shared.solid) {
    shared.solid = windMaterial({}, shared.time);
    shared.twoSided = windMaterial({ side: THREE.DoubleSide }, shared.time);
    shared.grass = [grassClump(9, 7), grassClump(12, 11, 1.3), grassClump(7, 13, 0.8)];
    shared.flowers = ["#f2d64b", "#f4f1ea", "#b07acb", "#d9534f", "#f29b38"].map((c, i) => flowerClump(c, 31 + i));
  }
  return shared;
}

// Biomes: species mixes (weights) for forests, parks and streets, shrubs, the grass colour and
// the share of streets with sidewalks that are lined with trees.
export const BIOMES = {
  boreal: { label: "Boreal", forest: { spruce: 5, pine: 3, birch: 2 }, park: { birch: 3, spruce: 2, maple: 2, pine: 1 },
    street: { maple: 2, birch: 1 }, shrub: { juniper: 1, bush: 2 }, grass: "#6c8c47", street_p: 0.45 },
  temperate: { label: "Temperate", forest: { oak: 3, maple: 2, ash: 2, birch: 1, spruce: 1, pine: 1 },
    park: { oak: 3, maple: 3, ash: 2, plane: 1, willow: 1, spruce: 1, birch: 1 },
    street: { maple: 3, plane: 2, ash: 2, oak: 1 }, shrub: { bush: 1 }, grass: "#5c8c3c", street_p: 0.7 },
  mediterranean: { label: "Mediterranean", forest: { stonePine: 4, oak: 2, cypress: 1, olive: 1 },
    park: { stonePine: 3, plane: 2, cypress: 2, olive: 2, palm: 1 }, street: { plane: 4, palm: 1, olive: 1 },
    shrub: { bush: 2, dryBush: 1, juniper: 1 }, grass: "#86964f", street_p: 0.55 },
  arid: { label: "Arid", forest: { acacia: 3, datePalm: 2, olive: 1 }, park: { datePalm: 4, olive: 2, acacia: 2, tropical: 1 },
    street: { datePalm: 3, tropical: 1 }, shrub: { dryBush: 1 }, grass: "#a3a060", street_p: 0.4 },
  highland: { label: "Highland savanna", forest: { eucalyptus: 4, acacia: 2, tropical: 2, cypress: 1 },
    park: { acacia: 3, tropical: 3, eucalyptus: 2, palm: 1, cypress: 1 }, street: { tropical: 2, acacia: 1, eucalyptus: 1, palm: 1 },
    shrub: { bush: 1, dryBush: 1 }, grass: "#86984a", street_p: 0.35 },
  tropical: { label: "Tropical", forest: { tropical: 5, palm: 2 }, park: { tropical: 4, palm: 3 }, street: { tropical: 3, palm: 2 },
    shrub: { bush: 1 }, grass: "#4c8733", street_p: 0.5 },
  australian: { label: "Australian", forest: { eucalyptus: 6, tropical: 1 }, park: { eucalyptus: 4, plane: 1, palm: 1 },
    street: { eucalyptus: 2, plane: 1 }, shrub: { dryBush: 1, bush: 1 }, grass: "#7d9247", street_p: 0.5 },
};

// The biome for a region (regionOf in classify3d.js) at a location.
export function biomeOf(regionId, [lon, lat]) {
  const a = Math.abs(lat);
  if (a > 56 || regionId === "nordic") return "boreal";
  switch (regionId) {
    case "mediterranean": return "mediterranean";
    case "france": return lat < 44.5 ? "mediterranean" : "temperate";
    case "mena": return "arid";
    case "subSaharan": return a < 7 && (lon < 30 || lon > 42) ? "tropical" : a > 22 ? (lon < 22 && lat < 0 ? "mediterranean" : "arid") : "highland";
    case "southAsia": return lat < 24 ? "tropical" : "arid";
    case "southeastAsia": return "tropical";
    case "latinAmerica": return a < 23 ? "tropical" : lat < -30 && lat > -38 && lon < -69 ? "mediterranean" : "temperate";
    case "northAmerica":
      if (lat < 28) return "tropical";
      if (lon < -115 && lat < 38) return "mediterranean";
      if (lon < -100 && lat < 38) return "arid";
      return lat > 52 ? "boreal" : "temperate";
    case "eastAsia": return lat < 25 ? "tropical" : "temperate";
    case "eastern": return lon > 50 && lat < 46 ? "arid" : "temperate";
    case "oceania": return lon > 165 && lat < -33 ? "temperate" : a < 20 ? "tropical" : "australian";
    default: return a < 23 ? "tropical" : "temperate";
  }
}

function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const weighted = (mix, r) => {
  const e = Object.entries(mix), total = e.reduce((s, [, w]) => s + w, 0);
  let x = r * total;
  return e.find(([, w]) => (x -= w) < 0)?.[0] ?? e[0][0];
};

function insideRing([x, y], ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
const inPoly = (p, poly) => insideRing(p, poly[0]) && !poly.slice(1).some((h) => insideRing(p, h));
const ringArea = (r) => Math.abs(r.reduce((a, [x1, y1], i) => { const [x2, y2] = r[(i + 1) % r.length]; return a + x1 * y2 - x2 * y1; }, 0)) / 2;

// A grid of things (rings or line segments) for quick "is anything near here" checks.
function gridIndex(items, boxOf, cell = 25) {
  const grid = new Map();
  items.forEach((it, i) => {
    const [x0, y0, x1, y1] = boxOf(it);
    for (let cx = Math.floor(x0 / cell); cx <= Math.floor(x1 / cell); cx++) {
      for (let cy = Math.floor(y0 / cell); cy <= Math.floor(y1 / cell); cy++) {
        const k = `${cx},${cy}`;
        if (!grid.has(k)) grid.set(k, []);
        grid.get(k).push(i);
      }
    }
  });
  return (x, y) => grid.get(`${Math.floor(x / cell)},${Math.floor(y / cell)}`) || [];
}
const ringBox = (r) => r.reduce((b, [x, y]) => [Math.min(b[0], x), Math.min(b[1], y), Math.max(b[2], x), Math.max(b[3], y)], [Infinity, Infinity, -Infinity, -Infinity]);

// areas: [{ kind, polys }] in local metres. buildings: footprint rings. roads: [{ pts, half, way }]
// (way: the road's type from classify3d.js). water: polygons. inside(p): in the area.
// ground(p): height. seed: per area. biome: a BIOMES key.
// Returns { group, trunks: [[x, y]...] (for walking collisions), update(camera, time), dispose }.
// pause: when given, awaited now and then, so a map chunk's plants are placed over several frames.
export async function buildNature({ areas, buildings, roads, water, inside, ground, seed, biome = "temperate", pause = null }) {
  let work = 0;
  const group = new THREE.Group();
  const disposables = [];
  const random = rng(seed);
  const B = BIOMES[biome] || BIOMES.temperate;

  // What may not have a plant on it.
  const bAt = gridIndex(buildings, ringBox);
  const segs = [];
  for (const r of roads) for (let i = 1; i < r.pts.length; i++) segs.push({ a: r.pts[i - 1], b: r.pts[i], half: r.half });
  const sAt = gridIndex(segs, (s) => [Math.min(s.a[0], s.b[0]) - s.half, Math.min(s.a[1], s.b[1]) - s.half,
    Math.max(s.a[0], s.b[0]) + s.half, Math.max(s.a[1], s.b[1]) + s.half]);
  const wAt = gridIndex(water, (p) => ringBox(p[0]), 50);
  const onRoad = ([x, y], margin) => sAt(x, y).some((i) => {
    const { a, b, half } = segs[i];
    const vx = b[0] - a[0], vy = b[1] - a[1], l2 = vx * vx + vy * vy || 1;
    const t = Math.max(0, Math.min(1, ((x - a[0]) * vx + (y - a[1]) * vy) / l2));
    return Math.hypot(a[0] + t * vx - x, a[1] + t * vy - y) < half + margin;
  });
  // In a building, or (with a margin) within it of one, checked at four points round.
  const nearBuilding = ([x, y], m) => bAt(x, y).some((i) => insideRing([x, y], buildings[i])
    || (m > 0 && [[m, 0], [-m, 0], [0, m], [0, -m]].some(([dx, dy]) => insideRing([x + dx, y + dy], buildings[i]))));
  const blocked = (p, margin) => !inside(p) || onRoad(p, margin) || nearBuilding(p, margin > 1 ? 1.5 : 0)
    || wAt(p[0], p[1]).some((i) => inPoly(p, water[i]));

  // How many of each to place per area, scaled down to the budget when there are too many.
  const kinds = ["tree", "shrub", "grass", "flower"];
  const wanted = Object.fromEntries(kinds.map((k) => [k, 0]));
  const plans = areas.map((a) => {
    const k = KINDS[a.kind];
    const area = a.polys.reduce((s, p) => s + ringArea(p[0]) - p.slice(1).reduce((h, r) => h + ringArea(r), 0), 0);
    const n = {};
    for (const t of kinds) { n[t] = k?.[t] ? area / k[t] : 0; wanted[t] += n[t]; }
    return { a, n, mix: k?.mix || "park" };
  });
  const scale = Object.fromEntries(kinds.map((t) => [t, Math.min(1, MAX[t] / (wanted[t] || 1))]));

  // spots: { p, species } per plant.
  const spots = { tree: [], shrub: [], grass: [], flower: [] };
  for (const { a, n, mix } of plans) {
    if (pause && ++work % 15 === 0) await pause();
    for (const poly of a.polys) {
      const [x0, y0, x1, y1] = ringBox(poly[0]);
      const share = (ringArea(poly[0]) || 1) / (a.polys.reduce((s, p) => s + ringArea(p[0]), 0) || 1);
      for (const t of kinds) {
        const count = Math.round(n[t] * scale[t] * share);
        for (let i = 0, tries = 0; i < count && tries < count * 4; tries++) {
          const p = [x0 + random() * (x1 - x0), y0 + random() * (y1 - y0)];
          if (!inPoly(p, poly) || blocked(p, t === "tree" ? 1.5 : t === "shrub" ? 0.8 : 0.3)) continue;
          const species = t === "tree" ? weighted(B[mix], random()) : t === "shrub" ? weighted(B.shrub, random()) : null;
          spots[t].push({ p, species });
          i++;
        }
      }
    }
  }
  // Street trees: some streets with sidewalks are lined with one species, every 9-13 m, just
  // beyond the sidewalk.
  const STREET = new Set(["primary", "secondary", "tertiary", "minor", "pedestrian"]);
  for (const r of roads) {
    const w = r.way;
    if (!w || !STREET.has(w.id) || !(w.sidewalk > 0 || w.id === "pedestrian") || random() > B.street_p) continue;
    const species = weighted(B.street, random()), gap = 9 + random() * 4;
    const off = (w.carriage ?? w.lane) / 2 + (w.sidewalk || 0) + 1.1;
    let run = random() * gap;
    for (let i = 1; i < r.pts.length; i++) {
      const [ax, ay] = r.pts[i - 1], [bx, by] = r.pts[i], l = Math.hypot(bx - ax, by - ay);
      if (!l) continue;
      const nx = -(by - ay) / l, ny = (bx - ax) / l;
      for (; run < l; run += gap) {
        const cx = ax + (bx - ax) * run / l, cy = ay + (by - ay) * run / l;
        for (const side of w.id === "pedestrian" ? [0] : [-1, 1]) {
          const p = [cx + nx * off * side, cy + ny * off * side];
          if (spots.tree.length < MAX.tree && !blocked(p, 1)) spots.tree.push({ p, species, street: true });
        }
      }
      run -= l;
    }
  }

  if (pause) await pause();
  // ---- trees and shrubs: grown per species, instanced; near ones in full ----
  const { solid, twoSided, time } = sharedParts();
  const variantsOf = (species) => {
    if (!shared.species.has(species)) shared.species.set(species, growSpecies(species, VARIANTS, 7));
    return shared.species.get(species);
  };
  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0), color = new THREE.Color();
  const bySet = new Map();      // species/variant -> { geo, items: [{ x, y, m, tint }] }
  for (const t of ["tree", "shrub"]) {
    for (const { p, species, street } of spots[t]) {
      const vars = variantsOf(species), v = Math.floor(random() * vars.length), key = `${species}/${v}`;
      if (!bySet.has(key)) bySet.set(key, { geo: vars[v], items: [] });
      const s = street ? 0.65 + random() * 0.3 : 0.75 + random() * 0.5;
      q.setFromAxisAngle(up, random() * Math.PI * 2);
      const m = new THREE.Matrix4().compose(new THREE.Vector3(p[0], ground(p) - 0.05, -p[1]), q, new THREE.Vector3(s, s * (0.9 + random() * 0.2), s));
      const tint = new THREE.Color().setHSL(0.25 + (random() - 0.5) * 0.06, 0.15 + random() * 0.1, 0.92 + random() * 0.1);
      bySet.get(key).items.push({ x: p[0], y: p[1], m, tint });
    }
  }
  const sets = [];
  for (const { geo, items } of bySet.values()) {
    const make = (g) => {
      if (!g) return null;
      const mesh = new THREE.InstancedMesh(g, solid, items.length);
      mesh.count = 0;
      mesh.frustumCulled = false;
      items.forEach((it, i) => mesh.setColorAt(i, it.tint));
      group.add(mesh);
      return mesh;
    };
    sets.push({ items, hi: make(geo.hi), lo: make(geo.lo) });
  }
  // Near ones in full, far ones simple (plants without a simple version always in full). Plants
  // all far from the camera, and already drawn simple, are left as they are (no work at all).
  let last = null, nearAny = true;
  const all = sets.flatMap((s) => s.items);
  const box = all.length ? all.reduce((b, it) => [Math.min(b[0], it.x), Math.min(b[1], it.y), Math.max(b[2], it.x), Math.max(b[3], it.y)],
    [Infinity, Infinity, -Infinity, -Infinity]) : null;
  function refresh(cam) {
    const reach = NEAR + Math.max(0, cam.y - 2) * 0.5;
    if (box) {
      const dx = Math.max(box[0] - cam.x, 0, cam.x - box[2]), dy = Math.max(box[1] + cam.z, 0, -cam.z - box[3]);
      const near = Math.hypot(dx, dy) < reach + 10;
      if (!near && !nearAny) return;
      nearAny = near;
    }
    for (const s of sets) {
      let h = 0, l = 0;
      for (const it of s.items) {
        if (!s.lo || Math.hypot(it.x - cam.x, -it.y - cam.z) < reach) { s.hi.setMatrixAt(h, it.m); s.hi.setColorAt(h++, it.tint); }
        else { s.lo.setMatrixAt(l, it.m); s.lo.setColorAt(l++, it.tint); }
      }
      for (const [mesh, n] of [[s.hi, h], [s.lo, l]]) {
        if (!mesh) continue;
        mesh.count = n;
        mesh.instanceMatrix.needsUpdate = true;
        if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      }
    }
  }

  if (pause) await pause();
  // ---- grass and flowers: a few clump shapes, tinted per clump ----
  const clumps = (list, geos, mat, tintOf, sizeOf) => {
    if (!list.length) return;
    const groups = geos.map(() => []);
    for (const s of list) groups[Math.floor(random() * geos.length)].push(s);
    geos.forEach((g, gi) => {
      const items = groups[gi];
      if (!items.length) return;
      const mesh = new THREE.InstancedMesh(g, mat, items.length);
      items.forEach(({ p }, i) => {
        const s = sizeOf();
        q.setFromAxisAngle(up, random() * Math.PI * 2);
        m4.compose(new THREE.Vector3(p[0], ground(p) - 0.02, -p[1]), q, new THREE.Vector3(s, s * (0.8 + random() * 0.6), s));
        mesh.setMatrixAt(i, m4);
        if (tintOf) mesh.setColorAt(i, tintOf());
      });
      mesh.computeBoundingSphere();
      group.add(mesh);
    });
  };
  const grassColor = new THREE.Color(B.grass);
  clumps(spots.grass, shared.grass, twoSided,
    () => color.copy(grassColor).offsetHSL((random() - 0.5) * 0.05, (random() - 0.5) * 0.1, (random() - 0.5) * 0.08), () => 0.8 + random() * 0.9);
  clumps(spots.flower, shared.flowers, twoSided,
    null, () => 0.9 + random() * 0.5);

  return {
    group,
    trunks: spots.tree.map((s) => s.p),
    counts: Object.fromEntries([...bySet].map(([k, v]) => [k, v.items.length])),
    update(camera, t) {
      time.uTime.value = t;
      const c = camera.position;
      if (!last || Math.hypot(c.x - last.x, c.y - last.y, c.z - last.z) > 8) { refresh(c); last = c.clone(); }
    },
    // The shapes and materials are shared; only this area's instance lists are freed.
    dispose: () => { disposables.forEach((d) => d.dispose()); group.traverse((o) => { if (o.isInstancedMesh) o.dispose(); }); },
  };
}

// The kind of green area a tile feature is, or null (landcover and landuse layers).
export function greenKind(props) {
  const sub = props.subclass, cls = props.class;
  if (cls === "wood") return sub === "forest" ? "forest" : "wood";
  if (cls === "grass") return KINDS[sub] ? sub : "grass";
  if (cls === "cemetery" || cls === "village_green") return cls;
  if (cls === "park") return "park";
  return null;
}
