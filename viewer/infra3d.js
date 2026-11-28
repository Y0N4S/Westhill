// Infrastructure in the 3D view, built from the street-map tiles' transportation and water data:
// roads as surfaces at their real widths (with centre lines on main roads), bridges as raised
// decks with railings and pillars that ramp down at their ends, railways as a gravel bed with two
// rails, and water as a shiny surface. Ground-level pieces are cut to the area's floor by the
// stencil the floor writes; bridges are kept when their middle is inside the area.
import * as THREE from "three";
import { mergeGeometries } from "./lib/three/BufferGeometryUtils.js";

// Width (m) and colour per road class, and the small lift that keeps bigger roads on top at junctions.
const ROADS = {
  motorway:  { w: 14, color: "#4f5259", lift: 0.10, centre: true },
  trunk:     { w: 12, color: "#53565d", lift: 0.09, centre: true },
  primary:   { w: 10, color: "#585b62", lift: 0.08, centre: true },
  secondary: { w: 9,  color: "#5d6067", lift: 0.07, centre: true },
  tertiary:  { w: 8,  color: "#63666c", lift: 0.06 },
  minor:     { w: 6,  color: "#6a6d73", lift: 0.05 },
  service:   { w: 4,  color: "#73767b", lift: 0.045 },
  track:     { w: 3,  color: "#9a8a6e", lift: 0.04 },
  path:      { w: 1.8, color: "#cbbd9f", lift: 0.035 },
};
const RAIL = { w: 3.2, color: "#8b8277", lift: 0.05, gauge: 1.435 };
export const ROAD_CLASSES = [...Object.keys(ROADS), "rail", "transit"];
const DECK = 6;          // bridge deck height per bridge layer (m)
const RAMP = 40;         // length over which a bridge comes down to the ground at a free end (m)
const DECK_THICK = 0.8, RAIL_H = 1.0, PILLAR_EVERY = 30;
const ABOVE = 0.12;      // extra lift of everything at ground level over the floor (m)

// lines: [{ pts: [[x,y],...] local metres, cls, bridge, layer }]
// inside(p): whether a local point is in the area. ground([x, y]): ground height there (m).
// Returns { group, decks, pillars, dispose }; deck heights are absolute (same scale as ground).
// step: how finely ground-level lines are cut to follow the floor (m). Water is draped on the
// floor by the 3D view itself.
export function buildInfrastructure({ lines, inside, ground = () => 0, step = 6 }) {
  const group = new THREE.Group();
  const disposables = [];
  const keep = (x) => { disposables.push(x); return x; };
  // Ground pieces draw only where the floor is (stencil 1, written by the floor).
  const onFloor = (mat) => overGround(Object.assign(mat, {
    stencilWrite: true, stencilRef: 1, stencilFunc: THREE.EqualStencilFunc,
    stencilZPass: THREE.KeepStencilOp, stencilFail: THREE.KeepStencilOp, stencilZFail: THREE.KeepStencilOp }));

  // ---- ground roads and rails ----
  const byColor = new Map();   // colour -> geometries (merged per colour)
  const add = (color, geo) => { if (!byColor.has(color)) byColor.set(color, []); byColor.get(color).push(geo); };
  // Lines are cut into short pieces, and every corner of every strip (both road edges, not just
  // the centre line) takes the floor's height there plus a lift, so nothing dips under the ground.
  const onGround = (lift) => (x, y) => ground([x, y]) + ABOVE + lift;
  for (const l of lines.filter((l) => !l.bridge)) {
    const pts = resample(l.pts, step);
    if (l.cls === "rail" || l.cls === "transit") {
      add(RAIL.color, ribbon(pts, RAIL.w, onGround(RAIL.lift)));
      for (const side of [-1, 1]) add("#3d3f44", ribbon(offset(pts, side * RAIL.gauge / 2), 0.12, onGround(RAIL.lift + 0.12)));
      continue;
    }
    const r = ROADS[l.cls] || ROADS.minor;
    add(r.color, ribbon(pts, r.w, onGround(r.lift)));
    if (r.centre) add("#f1efe9", dashes(pts, 0.16, onGround(r.lift + 0.015)));
  }
  for (const [color, geos] of byColor) {
    const merged = keep(mergeGeometries(geos.filter(Boolean).map(plain), false));
    geos.forEach((g) => g?.dispose());
    if (!merged) continue;
    const mesh = new THREE.Mesh(merged, keep(onFloor(new THREE.MeshLambertMaterial({ color }))));
    mesh.renderOrder = 2;
    group.add(mesh);
  }

  // ---- bridges ----
  const decks = buildDecks(lines.filter((l) => l.bridge), inside, ground);
  const deckGeos = [], railGeos = [], lineGeos = [], pillars = [];
  for (const d of decks) {
    const r = d.cls === "rail" || d.cls === "transit" ? RAIL : ROADS[d.cls] || ROADS.minor;
    d.half = r.w / 2;
    const h = (i) => d.h[i];
    const onDeck = (off) => (x, y, i, t = 0) => (i > 0 && t ? d.h[i - 1] + (d.h[i] - d.h[i - 1]) * t : d.h[i]) + off;
    deckGeos.push(slab(d.pts, r.w, h));
    railGeos.push(wall(offset(d.pts, r.w / 2), h), wall(offset(d.pts, -r.w / 2), h));
    lineGeos.push(ribbon(d.pts, r.w - 0.4, onDeck(0.03)));
    if (r.centre) lineGeos.push(dashes(d.pts, 0.16, onDeck(0.05)));
    // Pillars where the deck is high enough to need them.
    for (let s = Math.ceil(d.from / PILLAR_EVERY) * PILLAR_EVERY + PILLAR_EVERY / 2; s < d.to; s += PILLAR_EVERY) {
      const { p, hh } = d.at(s), g0 = ground(p);
      if (hh - g0 < 2.5) continue;
      const box = new THREE.BoxGeometry(1.2, hh - DECK_THICK - g0, 1.2);
      box.translate(p[0], g0 + (hh - DECK_THICK - g0) / 2, -p[1]);
      deckGeos.push(box);
      pillars.push(p);
    }
  }
  const addMerged = (geos, mat) => {
    geos = geos.filter(Boolean).map(plain);
    if (!geos.length) return;
    const merged = keep(mergeGeometries(geos, false));
    geos.forEach((g) => g.dispose());
    group.add(new THREE.Mesh(merged, keep(mat)));
  };
  addMerged(deckGeos, new THREE.MeshLambertMaterial({ color: "#b9b2a6", side: THREE.DoubleSide }));
  addMerged(railGeos, new THREE.MeshLambertMaterial({ color: "#d8d2c7", side: THREE.DoubleSide }));
  addMerged(lineGeos.filter(Boolean), new THREE.MeshLambertMaterial({ color: "#5d6067" }));

  return { group, decks, pillars, dispose: () => disposables.forEach((d) => d.dispose()) };
}

// Infrastructure overrides the terrain: its depth is pulled toward the camera by a fraction of the
// distance (about 1 m at 1 km, a few cm up close), so the ground never shows through a road, rail
// or water surface, while buildings standing in front still hide it. Works on the logarithmic
// depth the 3D view uses.
export const DEPTH_BIAS = 0.00025;
export function overGround(mat) {
  mat.onBeforeCompile = (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace("#include <logdepthbuf_fragment>",
      `#include <logdepthbuf_fragment>
      #if defined( USE_LOGARITHMIC_DEPTH_BUFFER )
        gl_FragDepth = max(0.0, gl_FragDepth - ${DEPTH_BIAS.toFixed(6)});
      #endif`);
  };
  mat.customProgramCacheKey = () => "overGround";
  return mat;
}

// ---------- bridges: deck heights along each bridge line ----------
// The tiles hand over a bridge as several pieces: cut at tile edges (overlapping a little), split
// where OSM splits it, and sometimes the same stretch twice. Pieces of one bridge are grouped, its
// real ends found, and its height at any point depends only on the distance to the nearest real
// end, so every piece agrees on the height everywhere.
function buildDecks(bridges, inside, ground) {
  const pieces = bridges.map((b) => ({ ...b, pts: resample(b.pts, 8), H: DECK * Math.max(1, Number(b.layer) || 1) }))
    .filter((b) => b.pts.length > 1);
  const NEAR = 3;
  const ends = (b) => [b.pts[0], b.pts[b.pts.length - 1]];
  const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  // A point a few metres into piece o from its end e.
  const into = (o, e) => {
    const pts = dist(o.pts[0], e) <= dist(o.pts[o.pts.length - 1], e) ? o.pts : [...o.pts].reverse();
    return pts[Math.min(pts.length - 1, 1)];
  };

  // Group touching pieces of the same height into bridges.
  const group = pieces.map((_, i) => i);
  const root = (i) => (group[i] === i ? i : (group[i] = root(group[i])));
  pieces.forEach((a, i) => pieces.forEach((b, j) => {
    if (j > i && a.H === b.H && (ends(a).some((e) => distToLine(e, b.pts) < NEAR) || ends(b).some((e) => distToLine(e, a.pts) < NEAR))) group[root(i)] = root(j);
  }));

  // A piece end is a real end of the bridge unless the bridge carries on from it: it lies inside
  // another piece, or another piece starts there and heads away (rather than lying on top of this one).
  const isRealEnd = (e, self, mates) => mates.every((o) => {
    if (o === self || distToLine(e, o.pts) >= NEAR) return true;
    const oe = ends(o).find((x) => dist(x, e) < NEAR);
    if (!oe) return false;                                   // inside o: carries on
    return distToLine(into(o, oe), self.pts) < NEAR;         // o lies along this piece: same end
  });

  const heightFn = new Map();   // root -> h(point)
  for (const b of pieces) {
    const r = root(pieces.indexOf(b));
    if (heightFn.has(r)) continue;
    const mates = pieces.filter((_, i) => root(i) === r);
    const real = mates.flatMap((m) => ends(m).filter((e) => isRealEnd(e, m, mates)));
    const span = real.length > 1 ? Math.max(...real.flatMap((a) => real.map((c) => dist(a, c)))) : RAMP * 3;
    const R = Math.min(RAMP, span / 2.2), H = b.H;
    // The deck is at least its clearance above the ground under it (coming down to the ground at
    // the real ends), and where the bridge has two ends, at least the straight line between the
    // ground at its ends, so it spans a valley instead of dipping into it.
    const lift = (p) => H * Math.min(1, real.length ? Math.min(...real.map((e) => dist(p, e))) / R : 1);
    let line = () => -Infinity;
    if (real.length === 2) {
      const [a, c] = real, ga = ground(a), gc = ground(c), vx = c[0] - a[0], vy = c[1] - a[1], l2 = vx * vx + vy * vy || 1;
      line = (p) => ga + (gc - ga) * Math.max(0, Math.min(1, ((p[0] - a[0]) * vx + (p[1] - a[1]) * vy) / l2));
    }
    heightFn.set(r, (p) => Math.max(line(p), ground(p) + lift(p)));
  }

  const out = [];
  for (const b of pieces) {
    const cum = [0];
    for (let i = 1; i < b.pts.length; i++) cum.push(cum[i - 1] + Math.hypot(b.pts[i][0] - b.pts[i - 1][0], b.pts[i][1] - b.pts[i - 1][1]));
    if (cum[cum.length - 1] < 2) continue;
    const hPt = heightFn.get(root(pieces.indexOf(b)));
    const hAt = (s) => {
      let i = 1;
      while (i < cum.length - 1 && cum[i] < s) i++;
      const t = (s - cum[i - 1]) / (cum[i] - cum[i - 1] || 1);
      return hPt([b.pts[i - 1][0] + t * (b.pts[i][0] - b.pts[i - 1][0]), b.pts[i - 1][1] + t * (b.pts[i][1] - b.pts[i - 1][1])]);
    };
    // Only the stretches inside the area are built (heights still follow the whole bridge).
    let run = [];
    const flush = () => {
      if (run.length > 1) {
        const pts = run.map((i) => b.pts[i]), rc = run.map((i) => cum[i]);
        const d = { pts, cls: b.cls, cum: rc, from: rc[0], to: rc[rc.length - 1], h: rc.map(hAt), hAt };
        d.at = (s) => {
          let i = 1;
          while (i < rc.length - 1 && rc[i] < s) i++;
          const t = (s - rc[i - 1]) / (rc[i] - rc[i - 1] || 1);
          return { p: [pts[i - 1][0] + t * (pts[i][0] - pts[i - 1][0]), pts[i - 1][1] + t * (pts[i][1] - pts[i - 1][1])], hh: hAt(s) };
        };
        out.push(d);
      }
      run = [];
    };
    b.pts.forEach((p, i) => (inside(p) ? run.push(i) : flush()));
    flush();
  }
  return out;
}

// Deck surface heights under a point (for walking): one entry per deck the point is on.
export function deckHeightsAt(decks, [x, y]) {
  const hs = [];
  for (const d of decks) {
    let best = null;   // the nearest stretch of this deck
    for (let i = 1; i < d.pts.length; i++) {
      const [ax, ay] = d.pts[i - 1], [bx, by] = d.pts[i];
      const vx = bx - ax, vy = by - ay, l2 = vx * vx + vy * vy;
      if (!l2) continue;
      const t = Math.max(0, Math.min(1, ((x - ax) * vx + (y - ay) * vy) / l2));
      const dist = Math.hypot(ax + t * vx - x, ay + t * vy - y);
      if (dist <= d.half && (!best || dist < best.dist)) best = { dist, s: d.cum[i - 1] + t * Math.sqrt(l2) };
    }
    if (best) hs.push(d.hAt(best.s) + 0.03);
  }
  return hs;
}

// Same layout for every piece so they can be merged: no index, only positions and normals.
function plain(g) {
  const out = g.index ? g.toNonIndexed() : g;
  if (out !== g) g.dispose();
  for (const name of Object.keys(out.attributes)) if (name !== "position" && name !== "normal") out.deleteAttribute(name);
  return out;
}

// ---------- geometry helpers (local x east, y north -> scene x, z = -y) ----------
function resample(pts, step) {
  const out = [pts[0]];
  for (let i = 1; i < pts.length; i++) {
    const [ax, ay] = pts[i - 1], [bx, by] = pts[i];
    const n = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / step));
    for (let k = 1; k <= n; k++) out.push([ax + (bx - ax) * k / n, ay + (by - ay) * k / n]);
  }
  return out;
}
function distToLine(p, pts) {
  let best = Infinity;
  for (let i = 1; i < pts.length; i++) {
    const [ax, ay] = pts[i - 1], [bx, by] = pts[i];
    const vx = bx - ax, vy = by - ay, l2 = vx * vx + vy * vy || 1;
    const t = Math.max(0, Math.min(1, ((p[0] - ax) * vx + (p[1] - ay) * vy) / l2));
    best = Math.min(best, Math.hypot(ax + t * vx - p[0], ay + t * vy - p[1]));
  }
  return best;
}
// Unit normal (to the left) of the line at each vertex, averaged over its two segments.
function normals(pts) {
  return pts.map((_, i) => {
    const a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)];
    const dx = b[0] - a[0], dy = b[1] - a[1], l = Math.hypot(dx, dy) || 1;
    return [-dy / l, dx / l];
  });
}
function offset(pts, d) {
  const n = normals(pts);
  return pts.map(([x, y], i) => [x + n[i][0] * d, y + n[i][1] * d]);
}
// A strip along the line, with a round cap at every vertex so joints have no gaps. hAt(x, y, i)
// gives the height of each corner (i: the line vertex it belongs to).
function ribbon(pts, width, hAt) {
  if (pts.length < 2) return null;
  const pos = [], half = width / 2;
  const push = (x, y, i) => pos.push(x, hAt(x, y, i), -y);
  for (let i = 1; i < pts.length; i++) {
    const [ax, ay] = pts[i - 1], [bx, by] = pts[i];
    const l = Math.hypot(bx - ax, by - ay);
    if (!l) continue;
    const nx = -(by - ay) / l * half, ny = (bx - ax) / l * half;
    push(ax + nx, ay + ny, i - 1); push(ax - nx, ay - ny, i - 1); push(bx + nx, by + ny, i);
    push(bx + nx, by + ny, i); push(ax - nx, ay - ny, i - 1); push(bx - nx, by - ny, i);
  }
  for (let i = 0; i < pts.length; i++) {
    const [cx, cy] = pts[i];
    for (let k = 0; k < 8; k++) {
      const a0 = (k / 8) * Math.PI * 2, a1 = ((k + 1) / 8) * Math.PI * 2;
      push(cx, cy, i);
      push(cx + Math.cos(a1) * half, cy + Math.sin(a1) * half, i);
      push(cx + Math.cos(a0) * half, cy + Math.sin(a0) * half, i);
    }
  }
  return upGeometry(pos);
}
// Dashed centre line: 3 m dashes, 6 m gaps. hAt(x, y, i, t): height at a point t of the way
// along the segment ending at vertex i.
function dashes(pts, width, hAt) {
  const pos = [], half = width / 2;
  let carry = 0;
  for (let i = 1; i < pts.length; i++) {
    const [ax, ay] = pts[i - 1], [bx, by] = pts[i];
    const l = Math.hypot(bx - ax, by - ay);
    if (!l) continue;
    const ux = (bx - ax) / l, uy = (by - ay) / l, nx = -uy * half, ny = ux * half;
    for (let s = carry; s < l; s += 9) {
      const e = Math.min(l, s + 3);
      const x0 = ax + ux * s, y0 = ay + uy * s, x1 = ax + ux * e, y1 = ay + uy * e;
      const h0 = hAt(x0, y0, i, s / l), h1 = hAt(x1, y1, i, e / l);
      pos.push(x0 + nx, h0, -(y0 + ny), x0 - nx, h0, -(y0 - ny), x1 + nx, h1, -(y1 + ny),
        x1 + nx, h1, -(y1 + ny), x0 - nx, h0, -(y0 - ny), x1 - nx, h1, -(y1 - ny));
      carry = s + 9 - l;
    }
    if (carry < 0) carry = 0;
  }
  return pos.length ? upGeometry(pos) : null;
}
function upGeometry(pos) {
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  const n = new Float32Array(pos.length);
  for (let i = 1; i < n.length; i += 3) n[i] = 1;
  g.setAttribute("normal", new THREE.BufferAttribute(n, 3));
  return g;
}
// Bridge deck: a box-like slab following the line, its top at the deck height.
function slab(pts, width, hAt) {
  const L = offset(pts, width / 2), Rr = offset(pts, -width / 2);
  const pos = [];
  const v = ([x, y], h) => [x, h, -y];
  const quad = (a, b, c, d) => pos.push(...a, ...b, ...c, ...c, ...b, ...d);
  for (let i = 1; i < pts.length; i++) {
    const t0 = hAt(i - 1), t1 = hAt(i), b0 = t0 - DECK_THICK, b1 = t1 - DECK_THICK;
    quad(v(L[i - 1], t0), v(Rr[i - 1], t0), v(L[i], t1), v(Rr[i], t1));         // top
    quad(v(Rr[i - 1], b0), v(L[i - 1], b0), v(Rr[i], b1), v(L[i], b1));         // underside
    quad(v(L[i - 1], b0), v(L[i - 1], t0), v(L[i], b1), v(L[i], t1));           // sides
    quad(v(Rr[i - 1], t0), v(Rr[i - 1], b0), v(Rr[i], t1), v(Rr[i], b1));
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.computeVertexNormals();
  return g;
}
// Railing along one edge of a deck.
function wall(pts, hAt) {
  const pos = [];
  for (let i = 1; i < pts.length; i++) {
    const [ax, ay] = pts[i - 1], [bx, by] = pts[i], ha = hAt(i - 1), hb = hAt(i);
    pos.push(ax, ha, -ay, bx, hb, -by, ax, ha + RAIL_H, -ay, ax, ha + RAIL_H, -ay, bx, hb, -by, bx, hb + RAIL_H, -by);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.computeVertexNormals();
  return g;
}
