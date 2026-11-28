// Trees and grass in the 3D view, placed where the street-map tiles mark green areas:
//   woods and forests      dense trees (leafy and conifer)
//   parks, gardens, ...    a few scattered trees, and grass
//   scrub, heath           shrubs
//   lawns, meadows, ...    grass
// Nothing goes on a road, in a building or in water, and everything stands on the terrain.
// Positions come from a seeded random sequence per area, so everyone sees the same trees.
// The map data has no individual trees, so these are representative, not surveyed.
import * as THREE from "three";

// Per kind of area: square metres per tree / shrub / grass clump (0 = none).
const KINDS = {
  wood:   { tree: 45, shrub: 0, grass: 0 },
  forest: { tree: 45, shrub: 0, grass: 0 },
  scrub:  { tree: 0, shrub: 30, grass: 40 },
  heath:  { tree: 0, shrub: 60, grass: 30 },
  shrubbery: { tree: 0, shrub: 25, grass: 0 },
  park:   { tree: 350, shrub: 0, grass: 14 },
  recreation_ground: { tree: 600, shrub: 0, grass: 14 },
  garden: { tree: 500, shrub: 250, grass: 18 },
  grass:  { tree: 0, shrub: 0, grass: 14 },
  grassland: { tree: 0, shrub: 0, grass: 12 },
  meadow: { tree: 0, shrub: 0, grass: 12 },
  golf_course: { tree: 900, shrub: 0, grass: 20 },
  cemetery: { tree: 400, shrub: 0, grass: 18 },
  village_green: { tree: 600, shrub: 0, grass: 14 },
};
const MAX = { tree: 15000, shrub: 6000, grass: 60000 };

// A small fast seeded random generator (mulberry32).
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

// areas: [{ kind, polys }] in local metres. buildings: footprint rings. roads: [{ pts, half }]
// (half width). water: polygons. inside(p): in the area. ground(p): height. seed: per area.
// Returns { group, trunks: [[x, y]...] (for walking collisions), dispose }.
export function buildNature({ areas, buildings, roads, water, inside, ground, seed }) {
  const group = new THREE.Group();
  const disposables = [];
  const random = rng(seed);

  // What may not have a tree or grass on it.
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
  const blocked = (p, margin) => !inside(p) || onRoad(p, margin) || bAt(p[0], p[1]).some((i) => insideRing(p, buildings[i]))
    || wAt(p[0], p[1]).some((i) => inPoly(p, water[i]));

  // How many of each to place per area, scaled down to the budget when there are too many.
  const wanted = { tree: 0, shrub: 0, grass: 0 };
  const plans = areas.map((a) => {
    const k = KINDS[a.kind];
    const area = a.polys.reduce((s, p) => s + ringArea(p[0]) - p.slice(1).reduce((h, r) => h + ringArea(r), 0), 0);
    const n = {};
    for (const t of ["tree", "shrub", "grass"]) { n[t] = k?.[t] ? area / k[t] : 0; wanted[t] += n[t]; }
    return { a, n };
  });
  const scale = Object.fromEntries(Object.keys(MAX).map((t) => [t, Math.min(1, MAX[t] / (wanted[t] || 1))]));

  const spots = { tree: [], shrub: [], grass: [] };
  for (const { a, n } of plans) {
    for (const poly of a.polys) {
      const [x0, y0, x1, y1] = ringBox(poly[0]);
      const share = (ringArea(poly[0]) || 1) / (a.polys.reduce((s, p) => s + ringArea(p[0]), 0) || 1);
      for (const t of ["tree", "shrub", "grass"]) {
        const count = Math.round(n[t] * scale[t] * share);
        for (let i = 0, tries = 0; i < count && tries < count * 4; tries++) {
          const p = [x0 + random() * (x1 - x0), y0 + random() * (y1 - y0)];
          if (!inPoly(p, poly) || blocked(p, t === "grass" ? 0.3 : 1.5)) continue;
          spots[t].push(p);
          i++;
        }
      }
    }
  }

  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0);
  const color = new THREE.Color();
  const place = (mesh, i, [x, y], s, sy, h, rot) => {
    q.setFromAxisAngle(up, rot);
    m4.compose(new THREE.Vector3(x, h, -y), q, new THREE.Vector3(s, sy, s));
    mesh.setMatrixAt(i, m4);
  };
  const instanced = (geo, mat, count) => {
    disposables.push(geo, mat);
    const mesh = new THREE.InstancedMesh(geo, mat, count);
    group.add(mesh);
    return mesh;
  };

  // ---- trees: about a quarter conifers; trunk, then a canopy ----
  const trees = spots.tree;
  if (trees.length) {
    const kinds = trees.map(() => random() < 0.27);   // true = conifer
    const nCon = kinds.filter(Boolean).length, nLeaf = trees.length - nCon;
    const trunkGeo = new THREE.CylinderGeometry(0.16, 0.24, 1, 6);
    trunkGeo.translate(0, 0.5, 0);
    const trunks = instanced(trunkGeo, new THREE.MeshLambertMaterial({ color: "#6b4f37" }), trees.length);
    const leafGeo = new THREE.IcosahedronGeometry(1, 1);
    const leaves = nLeaf ? instanced(leafGeo, new THREE.MeshLambertMaterial({ color: "#ffffff", flatShading: true }), nLeaf) : null;
    const coneGeo = new THREE.ConeGeometry(1, 1, 7);
    coneGeo.translate(0, 0.5, 0);
    const cones = nCon ? instanced(coneGeo, new THREE.MeshLambertMaterial({ color: "#ffffff", flatShading: true }), nCon) : null;
    let li = 0, ci = 0;
    trees.forEach((p, i) => {
      const g = ground(p), size = 0.75 + random() * 0.6, rot = random() * Math.PI * 2;
      if (kinds[i]) {
        const hgt = 9 * size;
        place(trunks, i, p, 1, hgt * 0.25, g, rot);
        place(cones, ci, p, 2.2 * size, hgt * 0.85, g + hgt * 0.18, rot);
        cones.setColorAt(ci++, color.setHSL(0.36 + random() * 0.04, 0.42, 0.2 + random() * 0.06));
      } else {
        const hgt = 7.5 * size;
        place(trunks, i, p, 1, hgt * 0.5, g, rot);
        const r = 2.6 * size;
        m4.compose(new THREE.Vector3(p[0], g + hgt * 0.5 + r * 0.55, -p[1]), q.setFromAxisAngle(up, rot),
          new THREE.Vector3(r, r * (0.8 + random() * 0.3), r));
        leaves.setMatrixAt(li, m4);
        leaves.setColorAt(li++, color.setHSL(0.24 + random() * 0.08, 0.45 + random() * 0.15, 0.26 + random() * 0.1));
      }
    });
    for (const m of [trunks, leaves, cones]) if (m) { m.instanceMatrix.needsUpdate = true; if (m.instanceColor) m.instanceColor.needsUpdate = true; m.computeBoundingSphere(); }
  }

  // ---- shrubs: low, wide blobs ----
  if (spots.shrub.length) {
    const geo = new THREE.IcosahedronGeometry(1, 0);
    geo.translate(0, 0.6, 0);
    const shrubs = instanced(geo, new THREE.MeshLambertMaterial({ color: "#ffffff", flatShading: true }), spots.shrub.length);
    spots.shrub.forEach((p, i) => {
      const s = 0.7 + random() * 0.8;
      place(shrubs, i, p, s * 1.2, s, ground(p) - 0.1, random() * Math.PI * 2);
      shrubs.setColorAt(i, color.setHSL(0.25 + random() * 0.07, 0.4, 0.24 + random() * 0.08));
    });
    shrubs.instanceMatrix.needsUpdate = true;
    shrubs.instanceColor.needsUpdate = true;
    shrubs.computeBoundingSphere();
  }

  // ---- grass: clumps of crossed blades ----
  if (spots.grass.length) {
    // Nine thin blades spread over a small patch, each leaning a little its own way.
    const blades = [], br = rng(7);
    for (let k = 0; k < 9; k++) {
      const a = br() * Math.PI * 2, d = br() * 0.22, x = Math.cos(a) * d, z = Math.sin(a) * d;
      const face = br() * Math.PI, w = 0.035, hgt = 0.35 + br() * 0.3;
      const fx = Math.cos(face) * w, fz = Math.sin(face) * w;
      const lean = br() * Math.PI * 2, lx = Math.cos(lean) * hgt * 0.3, lz = Math.sin(lean) * hgt * 0.3;
      blades.push(x - fx, 0, z - fz, x + fx, 0, z + fz, x + lx, hgt, z + lz);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(blades, 3));
    geo.computeVertexNormals();
    const grass = instanced(geo, new THREE.MeshLambertMaterial({ color: "#ffffff", side: THREE.DoubleSide }), spots.grass.length);
    spots.grass.forEach((p, i) => {
      const s = 0.8 + random() * 0.9;
      place(grass, i, p, s, s * (0.8 + random() * 0.6), ground(p) - 0.02, random() * Math.PI * 2);
      grass.setColorAt(i, color.setHSL(0.22 + random() * 0.08, 0.5 + random() * 0.15, 0.3 + random() * 0.12));
    });
    grass.instanceMatrix.needsUpdate = true;
    grass.instanceColor.needsUpdate = true;
    grass.computeBoundingSphere();
  }

  return { group, trunks: spots.tree, dispose: () => disposables.forEach((d) => d.dispose()) };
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
