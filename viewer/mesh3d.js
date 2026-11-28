// A small mesh builder for the procedural buildings and infrastructure: triangles go into one
// buffer with a colour per vertex (one colour per zone: wall, roof, trim, ...), flat-shaded, plus
// any extra per-vertex attributes the shaders need. Everything of one kind ends up as one mesh.
//
// Plan coordinates are local metres (x east, y north) with a height h; the scene is x, h, -y.
import * as THREE from "three";

export const V = (x, y, h) => [x, h, -y];

export class Builder {
  // extra: names of extra per-vertex float attributes, set with set({ name: value }).
  constructor(extra = []) {
    this.pos = [];
    this.col = [];
    this.extra = Object.fromEntries(extra.map((n) => [n, []]));
    this.cur = Object.fromEntries(extra.map((n) => [n, 0]));
    this.colors = new Map();
  }
  set(values) { Object.assign(this.cur, values); return this; }
  rgb(c) {
    if (typeof c !== "string") return c;
    let v = this.colors.get(c);
    if (!v) { const k = new THREE.Color(c); v = [k.r, k.g, k.b]; this.colors.set(c, v); }
    return v;
  }
  // A triangle (scene coordinates). With `toward`, it is turned to face that direction.
  tri(a, b, c, color, toward) {
    if (toward) {
      const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2], vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      if (nx * toward[0] + ny * toward[1] + nz * toward[2] < 0) [b, c] = [c, b];
    }
    const rgb = this.rgb(color);
    for (const p of [a, b, c]) {
      this.pos.push(p[0], p[1], p[2]);
      this.col.push(rgb[0], rgb[1], rgb[2]);
      for (const n in this.extra) this.extra[n].push(this.cur[n]);
    }
  }
  quad(a, b, c, d, color, toward) { this.tri(a, b, c, color, toward); this.tri(a, c, d, color, toward); }
  get empty() { return !this.pos.length; }
  geometry() {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute("color", new THREE.Float32BufferAttribute(this.col, 3));
    for (const [n, v] of Object.entries(this.extra)) g.setAttribute(n, new THREE.Float32BufferAttribute(v, 1));
    g.computeVertexNormals();   // non-indexed: flat normals
    return g;
  }
}

// ---------- plan helpers ----------
export const signedArea = (r) => r.reduce((a, [x1, y1], i) => { const [x2, y2] = r[(i + 1) % r.length]; return a + x1 * y2 - x2 * y1; }, 0) / 2;
const open = (ring) => (ring.length > 1 && ring[0][0] === ring[ring.length - 1][0] && ring[0][1] === ring[ring.length - 1][1] ? ring.slice(0, -1) : ring);
// Outer ring anticlockwise, holes clockwise (open rings, no repeated first point).
export function orient(poly) {
  return poly.map((ring, i) => {
    const r = open(ring);
    return (signedArea(r) > 0) === (i === 0) ? r : [...r].reverse();
  });
}
export function insideRing([x, y], ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
export function distToRing([x, y], ring) {
  let best = Infinity;
  for (let i = 0; i < ring.length; i++) {
    const [ax, ay] = ring[i], [bx, by] = ring[(i + 1) % ring.length];
    const vx = bx - ax, vy = by - ay, l2 = vx * vx + vy * vy || 1;
    const t = Math.max(0, Math.min(1, ((x - ax) * vx + (y - ay) * vy) / l2));
    best = Math.min(best, Math.hypot(ax + t * vx - x, ay + t * vy - y));
  }
  return best;
}
// Smallest rectangle around a ring (sides along one of its edges): centre, long axis u, sizes.
export function bestRect(ring) {
  let best = null;
  for (let i = 0; i < ring.length; i++) {
    const [ax, ay] = ring[i], [bx, by] = ring[(i + 1) % ring.length];
    const l = Math.hypot(bx - ax, by - ay);
    if (l < 0.5) continue;
    const ux = (bx - ax) / l, uy = (by - ay) / l;
    let s0 = Infinity, s1 = -Infinity, t0 = Infinity, t1 = -Infinity;
    for (const [x, y] of ring) {
      const s = x * ux + y * uy, t = -x * uy + y * ux;
      s0 = Math.min(s0, s); s1 = Math.max(s1, s); t0 = Math.min(t0, t); t1 = Math.max(t1, t);
    }
    const area = (s1 - s0) * (t1 - t0);
    if (!best || area < best.area) best = { area, ux, uy, s0, s1, t0, t1 };
  }
  if (!best) return null;
  let { ux, uy, s0, s1, t0, t1 } = best;
  const sm = (s0 + s1) / 2, tm = (t0 + t1) / 2;
  const cx = sm * ux - tm * uy, cy = sm * uy + tm * ux;
  let L = s1 - s0, W = t1 - t0;
  if (W > L) { [L, W] = [W, L]; [ux, uy] = [-uy, ux]; }
  // at(s, t): plan point s along the long axis, t across, from the centre.
  return { cx, cy, ux, uy, L, W, area: best.area, at: (s, t) => [cx + ux * s - uy * t, cy + uy * s + ux * t] };
}

// ---------- solids (plan rings; heights absolute) ----------
// Vertical walls along an oriented ring from h0 to h1, facing out.
export function walls(b, ring, h0, h1, color) {
  for (let i = 0; i < ring.length; i++) {
    const [ax, ay] = ring[i], [bx, by] = ring[(i + 1) % ring.length];
    if (ax === bx && ay === by) continue;
    b.quad(V(ax, ay, h0), V(bx, by, h0), V(bx, by, h1), V(ax, ay, h1), color, [by - ay, 0, bx - ax]);
  }
}
// A flat face over an oriented polygon at height h, facing up (or down).
export function cap(b, poly, h, color, down = false) {
  const contour = poly[0].map(([x, y]) => new THREE.Vector2(x, y));
  const holes = poly.slice(1).map((r) => r.map(([x, y]) => new THREE.Vector2(x, y)));
  const all = [...poly[0], ...poly.slice(1).flat()];
  const toward = [0, down ? -1 : 1, 0];
  for (const [i, j, k] of THREE.ShapeUtils.triangulateShape(contour, holes)) {
    b.tri(V(...all[i], h), V(...all[j], h), V(...all[k], h), color, toward);
  }
}
// A box standing on h0: centre (cx, cy), turned so its width runs along (ux, uy).
export function box(b, cx, cy, ux, uy, w, d, h0, h1, color, top = color) {
  const hw = w / 2, hd = d / 2;
  const ring = [[-hw, -hd], [hw, -hd], [hw, hd], [-hw, hd]].map(([s, t]) => [cx + ux * s - uy * t, cy + uy * s + ux * t]);
  walls(b, ring, h0, h1, color);
  cap(b, [ring], h1, top);
}
// A square beam between two scene points.
export function beam(b, p, q, size, color) {
  const d = new THREE.Vector3(q[0] - p[0], q[1] - p[1], q[2] - p[2]);
  const len = d.length();
  if (!len) return;
  d.divideScalar(len);
  const side = Math.abs(d.y) < 0.9 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0);
  const u = new THREE.Vector3().crossVectors(d, side).normalize().multiplyScalar(size / 2);
  const v = new THREE.Vector3().crossVectors(d, u).normalize().multiplyScalar(size / 2);
  const corner = (o, su, sv) => [o[0] + u.x * su + v.x * sv, o[1] + u.y * su + v.y * sv, o[2] + u.z * su + v.z * sv];
  const sides = [[1, 1], [-1, 1], [-1, -1], [1, -1]];
  for (let i = 0; i < 4; i++) {
    const [a1, a2] = sides[i], [b1, b2] = sides[(i + 1) % 4];
    const out = [u.x * (a1 + b1) + v.x * (a2 + b2), u.y * (a1 + b1) + v.y * (a2 + b2), u.z * (a1 + b1) + v.z * (a2 + b2)];
    b.quad(corner(p, a1, a2), corner(p, b1, b2), corner(q, b1, b2), corner(q, a1, a2), color, out);
  }
}
