// Infrastructure in the 3D view, built from the street-map tiles' transportation and water data.
// Every way is classified (classify3d.js) into a type with a cross-section: lanes and lane width,
// shoulders, sidewalks with curbs, markings (edge lines, lane dividers, centre lines: double or
// dashed, yellow in the Americas and white elsewhere), street lights (cobra-head, tall mast or
// lantern posts, by type), crash barriers and guardrails on motorways, and surfaces for paths,
// cycleways, steps and unpaved tracks. Railways get a ballast bed, sleepers and rails; trams lie
// in the street. Crossings are painted where footpaths cross streets. Markings and sidewalks stop
// short of junctions. Bridges are raised decks that ramp down at their ends, built by type:
// concrete parapets on hammerhead piers for roads, steel trusses for railways, light railings for
// footbridges. Ground-level pieces are cut to the area's floor by the stencil the floor writes.
import * as THREE from "three";
import { mergeGeometries } from "./lib/three/BufferGeometryUtils.js";
import { classifyWay } from "./classify3d.js";
import { Builder, V, box, beam } from "./mesh3d.js";
import { NIGHT } from "./buildings3d.js";

// Small lifts that keep bigger roads on top where they meet (m).
const LIFT = { motorway: 0.1, trunk: 0.09, primary: 0.08, secondary: 0.07, tertiary: 0.06, minor: 0.05, service: 0.045,
  track: 0.04, pedestrian: 0.038, footway: 0.035, cycleway: 0.036, steps: 0.035, path: 0.035, rail: 0.05, light_rail: 0.05, tram: 0.052 };
export const ROAD_CLASSES = ["motorway", "trunk", "primary", "secondary", "tertiary", "minor", "service", "track", "path", "rail", "transit"];
const DECK = 6;          // bridge deck height per bridge layer (m)
const DECK_THICK = 0.8, PILLAR_EVERY = 30;
const ABOVE = 0.12;      // extra lift of everything at ground level over the floor (m)
const CURB = 0.15;       // sidewalk height over the road (m)
const WHITE = "#f1efe9", YELLOW = "#e2b93b";
const STREETS = new Set(["primary", "secondary", "tertiary", "minor"]);

// lines: [{ pts: [[x,y],...] local metres, props (the tile's properties), bridge, layer }]
// inside(p): whether a local point is in the area. ground([x, y]): ground height there (m).
// blocked(p): whether a point is inside a building (no street lights there). americas: yellow
// centre lines. Returns { group, decks, pillars, dispose }; each line gets its `way` type.
// stencil: the stencil value of the floor these ground pieces belong to (each floor has its own,
// so pieces of one area or map chunk never draw on another's ground).
// pause: when given, awaited now and then, so a map chunk's roads are built over several frames.
export async function buildInfrastructure({ lines, inside, ground = () => 0, step = 6, americas = false, blocked = () => false,
  inWater = () => false, stencil = 1, pause = null, besideStreets = [] }) {
  let work = 0;
  const group = new THREE.Group();
  const disposables = [];
  const keep = (x) => { disposables.push(x); return x; };
  for (const l of lines) l.way = classifyWay(l.props || { class: l.cls }, americas);
  // Streets fitted between the buildings beside them (replacing each street with fitted pieces).
  const narrowed = besideStreets.length ? fitStreets(lines, besideStreets) : 0;
  // Ground pieces draw only where the floor is (stencil 1, written by the floor).
  const onFloor = (mat) => overGround(Object.assign(mat, {
    stencilWrite: true, stencilRef: stencil, stencilFunc: THREE.EqualStencilFunc,
    stencilZPass: THREE.KeepStencilOp, stencilFail: THREE.KeepStencilOp, stencilZFail: THREE.KeepStencilOp }));

  const ways = lines.filter((l) => !l.bridge);
  const roads = ways.filter((l) => !l.way.rail && !l.way.path);
  const junction = junctions(roads);
  const onRoad = roadIndex(roads);

  // ---- surfaces and markings (merged per colour, on the floor) ----
  const byColor = new Map();
  const add = (color, geo) => { if (!geo) return; if (!byColor.has(color)) byColor.set(color, []); byColor.get(color).push(geo); };
  const onGround = (lift) => (x, y) => ground([x, y]) + ABOVE + lift;
  const kit = new Builder();              // street furniture, barriers, sleepers, rails (solid, lit)
  const lights = [];                      // { x, y, h, angle, style }
  for (const l of ways) {
    if (pause && ++work % 40 === 0) await pause();
    const w = l.way, lift = LIFT[w.id] ?? 0.05;
    const pts = resample(l.pts, step);
    if (w.rail) { railway(add, kit, pts, w, onGround(lift), inside); continue; }
    add(w.color, ribbon(pts, w.carriage ?? w.lane, onGround(lift)));
    if (w.path) {
      if (w.centre === "bike") add(WHITE, dashes(pts, 0.1, onGround(lift + 0.012), 1.5, 3));
      if (w.centre === "steps") add("#8e897f", dashes(pts, w.lane, onGround(lift + 0.012), 0.08, 0.35));
    } else {
      const clear = runs(pts, (p) => !junction(p) && inside(p));
      const c = w.carriage / 2, lanesW = w.lanes * w.lane;
      const mark = (off, width, color, dashed) => {
        for (const run of clear) add(color, dashed ? dashes(offset(run, off), width, onGround(lift + 0.012), 3, 9) : ribbon(offset(run, off), width, onGround(lift + 0.012)));
      };
      const centreColor = w.yellow ? YELLOW : WHITE;
      if (w.edge && w.carriage > 7) { mark(lanesW / 2, 0.15, WHITE); mark(-lanesW / 2, 0.15, WHITE); }
      if (w.oneway || w.centre === "barrier") {
        for (let k = 1; k < w.lanes; k++) mark(-lanesW / 2 + k * w.lane, 0.13, WHITE, true);
      } else {
        const per = Math.floor(w.lanes / 2);
        for (let k = 1; k < per; k++) { mark(k * w.lane, 0.13, WHITE, true); mark(-k * w.lane, 0.13, WHITE, true); }
        if (w.centre === "double") { mark(0.12, 0.1, centreColor); mark(-0.12, 0.1, centreColor); }
        else if (w.centre === "dashed") mark(0, 0.12, centreColor, true);
      }
      // Sidewalks with curbs, both sides.
      if (w.sidewalk > 0) {
        for (const run of clear) for (const side of [-1, 1]) {
          add("#cbc6bc", ribbon(offset(run, side * (c + w.sidewalk / 2)), w.sidewalk, onGround(lift + CURB)));
          add("#aaa59b", curb(offset(run, side * c), onGround(lift), CURB, side));
        }
      }
      // Barriers: a concrete median barrier on the inner side of a motorway carriageway, guardrails outside.
      if (w.centre === "barrier" || w.guardrail) {
        for (const run of clear) {
          if (w.centre === "barrier" && w.oneway) jersey(kit, offset(run, c - 0.4), onGround(lift));
          if (w.guardrail) for (const side of w.oneway ? [-1] : [-1, 1]) guardrail(kit, offset(run, side * (c - 0.3)), onGround(lift));
        }
      }
      // Street lights at their spacing along the kerb, alternating sides on two-way streets.
      if (w.lights !== "none") {
        let k = 0;
        for (const { p, n } of along(pts, w.every, w.every / 2)) {
          const side = w.oneway ? -1 : (k++ % 2 ? 1 : -1);
          const off = c + (w.sidewalk ? w.sidewalk * 0.75 : 1.3);
          const q = [p[0] + n[0] * side * off, p[1] + n[1] * side * off];
          if (!inside(q) || blocked(q) || onRoad(q, 0.6) || junction(q)) continue;
          lights.push({ x: q[0], y: q[1], h: ground(q) + ABOVE + lift + (w.sidewalk ? CURB : 0), angle: Math.atan2(-n[1] * side, -n[0] * side), style: w.lights });
        }
      }
    }
  }
  if (pause) await pause();
  // Zebra crossings where footpaths cross streets.
  for (const z of crossings(ways.filter((l) => l.way.path && l.way.id !== "steps"), roads.filter((l) => STREETS.has(l.way.id)))) {
    if (inside(z.p)) add(WHITE, zebra(z, onGround((LIFT[z.road.id] ?? 0.05) + 0.014)));
  }
  for (const [color, geos] of byColor) {
    const list = geos.filter(Boolean).map(plain);
    if (!list.length) continue;
    const merged = keep(mergeGeometries(list, false));
    list.forEach((g) => g.dispose());
    const mesh = new THREE.Mesh(merged, keep(onFloor(new THREE.MeshLambertMaterial({ color }))));
    mesh.renderOrder = 2;
    group.add(mesh);
  }
  addLights(group, keep, lights);

  if (pause) await pause();
  // ---- bridges ----
  // What passes under a bridge sets how high it must be there: water, or a road, railway or path
  // crossing below (not one carrying on from the bridge's own ends).
  const below = crossingIndex(ways);
  const clearance = (p, dir) => Math.max(inWater(p) ? 2.5 : 0, below(p, dir));
  const decks = buildDecks(lines.filter((l) => l.bridge), inside, ground, clearance);
  const onWay = wayIndex(ways);
  const deckGeos = [], lineGeos = [], pillars = [];
  for (const d of decks) {
    const w = d.way, width = w.rail ? w.bed + 1.2 : Math.max(2.4, (w.carriage ?? w.lane) + 2 * (w.sidewalk || 0) + 1);
    d.half = width / 2;
    const h = (i) => d.h[i];
    const onDeck = (off) => (x, y, i, t = 0) => (i > 0 && t ? d.h[i - 1] + (d.h[i] - d.h[i - 1]) * t : d.h[i]) + off;
    deckGeos.push(slab(d.pts, width, h));
    if (w.rail) {
      lineGeos.push(ribbon(d.pts, w.bed, onDeck(0.03)));
      truss(kit, d, width, w.id === "rail" ? 5.5 : 4);
      for (const side of [-1, 1]) railLine(kit, offset(d.pts, side * w.gauge / 2), (i) => d.h[i] + 0.25);
    } else {
      lineGeos.push(ribbon(d.pts, width - 0.6, onDeck(0.03)));
      if (w.path) for (const side of [-1, 1]) railing(kit, offset(d.pts, side * (width / 2 - 0.1)), h);
      else for (const side of [-1, 1]) parapetWall(kit, offset(d.pts, side * (width / 2 - 0.2)), h, side);
      if (w.centre === "double" || w.centre === "dashed") lineGeos.push(dashes(d.pts, 0.16, onDeck(0.05), 3, 9));
    }
    // Piers where the deck is high enough to need them.
    const every = w.path ? 20 : w.rail ? 25 : PILLAR_EVERY;
    for (let s0 = Math.ceil(d.from / every) * every + every / 2; s0 < d.to; s0 += every) {
      // A pier never stands on a road, railway or path below (in a river is fine): shift it along
      // the bridge to the nearest clear spot (within a third of the spacing), or leave it out.
      let s = null;
      for (const off of [0, 3, -3, 6, -6, 9, -9]) {
        const t = s0 + off;
        if (t <= d.from || t >= d.to || Math.abs(off) > every / 3) continue;
        const at = d.at(t).p;
        if (!onWay(at, Math.max(0.6, width * 0.06))) { s = t; break; }
      }
      if (s === null) continue;
      const { p, hh } = d.at(s), g0 = ground(p);
      if (hh - g0 < 2.5) continue;
      const q = d.at(Math.min(d.to, s + 1)).p, l = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1;
      const ux = (q[0] - p[0]) / l, uy = (q[1] - p[1]) / l;
      pier(kit, p, ux, uy, g0, hh - DECK_THICK, width, w);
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
  addMerged(lineGeos, new THREE.MeshLambertMaterial({ color: "#5d6067" }));
  if (!kit.empty) group.add(new THREE.Mesh(keep(kit.geometry()), keep(new THREE.MeshLambertMaterial({ vertexColors: true }))));

  return { group, decks, pillars, narrowed, dispose: () => disposables.forEach((d) => d.dispose()) };
}

// ---------- streets fitted between buildings ----------
// The tiles give a road's class, not its width; the cross-section for the class can be wider than
// the street really is, running the road (and the cars on it) into the buildings beside it. Each
// ground-level road is cut into pieces of about 40 m; across each piece, every 4 m, the free space
// to the nearest building on either side is measured, and where it's narrower than the
// cross-section, the sidewalks go first, then lane width, then lanes. Changes `lines` in place;
// returns how many pieces were narrowed.
const PIECE = 40, CAR_ROOM = 2.1;   // half-widths (m): a car needs about this much clear each side of its line
function fitStreets(lines, rings) {
  const grid = new Map(), C = 20;
  rings.forEach((ring, k) => {
    const [x0, y0, x1, y1] = ring.reduce((b, [x, y]) => [Math.min(b[0], x), Math.min(b[1], y), Math.max(b[2], x), Math.max(b[3], y)], [Infinity, Infinity, -Infinity, -Infinity]);
    for (let gx = Math.floor(x0 / C); gx <= Math.floor(x1 / C); gx++) for (let gy = Math.floor(y0 / C); gy <= Math.floor(y1 / C); gy++) {
      const key = `${gx},${gy}`;
      if (!grid.has(key)) grid.set(key, []);
      grid.get(key).push(k);
    }
  });
  // How far a ray goes from p along d before it meets a building wall (up to max).
  const reach = (p, d, max) => {
    let best = max;
    const seen = new Set();
    for (let t = 0; t <= max + C; t += C / 2) {
      const q = [p[0] + d[0] * t, p[1] + d[1] * t];
      for (const k of grid.get(`${Math.floor(q[0] / C)},${Math.floor(q[1] / C)}`) || []) {
        if (seen.has(k)) continue;
        seen.add(k);
        const r = rings[k];
        for (let i = 1; i < r.length; i++) {
          const a = r[i - 1], b = r[i], ex = b[0] - a[0], ey = b[1] - a[1];
          const den = d[0] * ey - d[1] * ex;
          if (Math.abs(den) < 1e-9) continue;
          const wx = a[0] - p[0], wy = a[1] - p[1];
          const tt = (wx * ey - wy * ex) / den, u = (wx * d[1] - wy * d[0]) / den;
          if (tt >= 0 && u >= 0 && u <= 1 && tt < best) best = tt;
        }
      }
    }
    return best;
  };
  let narrowed = 0;
  const out = [];
  for (const l of lines) {
    const w = l.way;
    if (l.bridge || w.rail || w.path || l.pts.length < 2) { out.push(l); continue; }
    // Cut into pieces of about PIECE m.
    const pieces = [];
    let cur = [l.pts[0]], run = 0;
    for (let i = 1; i < l.pts.length; i++) {
      let [ax, ay] = l.pts[i - 1];
      const [bx, by] = l.pts[i];
      let segLen = Math.hypot(bx - ax, by - ay);
      while (run + segLen > PIECE) {
        const t = (PIECE - run) / segLen, cut = [ax + (bx - ax) * t, ay + (by - ay) * t];
        cur.push(cut);
        pieces.push(cur);
        cur = [cut];
        segLen -= PIECE - run;
        [ax, ay] = cut;
        run = 0;
      }
      cur.push([bx, by]);
      run += segLen;
    }
    if (cur.length > 1) pieces.push(cur);
    for (const pts of pieces) {
      // Free half-width across this piece.
      const want = w.total / 2;
      let free = Infinity;
      for (let i = 1; i < pts.length; i++) {
        const [ax, ay] = pts[i - 1], [bx, by] = pts[i], len = Math.hypot(bx - ax, by - ay);
        if (!len) continue;
        const n = [-(by - ay) / len, (bx - ax) / len];
        for (let s = 0; s <= len; s += 4) {
          const p = [ax + (bx - ax) * s / len, ay + (by - ay) * s / len];
          free = Math.min(free, reach(p, n, want + 1), reach(p, [-n[0], -n[1]], want + 1));
        }
      }
      // Every wall near the piece: its distance to the centre line (0 where it crosses it, as a
      // wall across a driveway does, which the sideways measuring above runs parallel to).
      const bx0 = Math.min(...pts.map((p) => p[0])) - want, by0 = Math.min(...pts.map((p) => p[1])) - want;
      const bx1 = Math.max(...pts.map((p) => p[0])) + want, by1 = Math.max(...pts.map((p) => p[1])) + want;
      const near = new Set();
      for (let gx = Math.floor(bx0 / C); gx <= Math.floor(bx1 / C); gx++) for (let gy = Math.floor(by0 / C); gy <= Math.floor(by1 / C); gy++) {
        for (const k of grid.get(`${gx},${gy}`) || []) near.add(k);
      }
      for (const k of near) {
        const r = rings[k];
        for (let j = 1; j < r.length; j++) {
          const a = r[j - 1], b = r[j];
          if (Math.max(a[0], b[0]) < bx0 || Math.min(a[0], b[0]) > bx1 || Math.max(a[1], b[1]) < by0 || Math.min(a[1], b[1]) > by1) continue;
          for (let i = 1; i < pts.length; i++) free = Math.min(free, segSegDist(a, b, pts[i - 1], pts[i]));
        }
      }
      // Narrowed where the free space is less than the cross-section, and closed to cars where
      // it's less than a car needs (even a lane that is no wider than its own surface).
      const fitted = free < Math.max(want, CAR_ROOM) ? fitWay(w, free) : w;
      if (fitted !== w) narrowed++;
      out.push({ ...l, pts, way: fitted });
    }
  }
  lines.length = 0;
  lines.push(...out);
  return narrowed;
}
// Shortest distance between two segments (0 if they cross).
function segSegDist(a, b, c, d) {
  const cross = (o, p, q) => (p[0] - o[0]) * (q[1] - o[1]) - (p[1] - o[1]) * (q[0] - o[0]);
  const d1 = cross(c, d, a), d2 = cross(c, d, b), d3 = cross(a, b, c), d4 = cross(a, b, d);
  if (((d1 > 0) !== (d2 > 0)) && ((d3 > 0) !== (d4 > 0))) return 0;
  const pd = (p, s0, s1) => segDist(p[0], p[1], { ax: s0[0], ay: s0[1], bx: s1[0], by: s1[1] });
  return Math.min(pd(a, c, d), pd(b, c, d), pd(c, a, b), pd(d, a, b));
}
// A cross-section narrowed to a free half-width: sidewalks first, then lane width, then lanes.
function fitWay(w, free) {
  const half = Math.max(1.5, free - 0.2);
  const sidewalk = Math.max(0, Math.min(w.sidewalk, half - w.carriage / 2));
  const carriage = Math.max(3, Math.min(w.carriage, 2 * (half - sidewalk)));
  let lanes = w.lanes, shoulder = w.shoulder;
  let lane = (carriage - 2 * shoulder) / lanes;
  while (lanes > 1 && lane < 2.7) { lanes--; lane = (carriage - 2 * shoulder) / lanes; }
  if (lane < 2.6) { shoulder = 0; lane = carriage / lanes; }
  const centre = lanes < 2 && !w.oneway ? "none" : w.centre;
  // Too narrow for a car (about 1.8 m wide, with room each side): walk or cycle it, don't drive.
  return { ...w, sidewalk, carriage, lanes, lane, shoulder, centre, total: carriage + 2 * sidewalk, fitted: true, noCars: free < CAR_ROOM };
}

// ---------- parts ----------
// Railway: ballast bed, sleepers and two rails (trams: rails set in a paved strip).
function railway(add, kit, pts, w, hAt, inside) {
  add(w.color, ribbon(pts, w.bed, hAt));
  const top = (x, y) => hAt(x, y) + (w.rail === "street" ? 0.005 : 0.12);
  for (const run of runs(pts, inside)) {     // solid parts only inside the area (the bed is cut by the floor)
    if (w.rail !== "street") {
      for (const { p, n } of along(run, 0.65, 0)) {
        const h = hAt(p[0], p[1]);
        box(kit, p[0], p[1], n[0], n[1], w.gauge + 1.1, 0.24, h, h + 0.12, "#6f655b", "#7a7065");
      }
    }
    for (const side of [-1, 1]) railLine(kit, offset(run, side * w.gauge / 2), (i, x, y) => top(x, y) + 0.07);
  }
}
function railLine(kit, pts, hAt) {
  for (let i = 1; i < pts.length; i++) {
    const [ax, ay] = pts[i - 1], [bx, by] = pts[i];
    beam(kit, V(ax, ay, hAt(i - 1, ax, ay)), V(bx, by, hAt(i, bx, by)), 0.1, "#55575b");
  }
}
// Concrete median barrier (New Jersey profile) along a line.
function jersey(kit, pts, hAt) {
  const nn = normals(pts);
  for (let i = 1; i < pts.length; i++) {
    const seg = (j, off, dh) => { const [x, y] = pts[j]; const xx = x + nn[j][0] * off, yy = y + nn[j][1] * off; return V(xx, yy, hAt(x, y) + dh); };
    for (const side of [-1, 1]) {
      kit.quad(seg(i - 1, side * 0.3, 0), seg(i, side * 0.3, 0), seg(i, side * 0.1, 0.85), seg(i - 1, side * 0.1, 0.85), "#c9c4b8",
        [nn[i][0] * side, 0.4, -nn[i][1] * side]);
    }
    kit.quad(seg(i - 1, -0.1, 0.85), seg(i, -0.1, 0.85), seg(i, 0.1, 0.85), seg(i - 1, 0.1, 0.85), "#d6d1c6", [0, 1, 0]);
  }
}
// Steel guardrail: posts every 4 m and a beam, along a line.
function guardrail(kit, pts, hAt) {
  for (const { p, n } of along(pts, 4, 1)) {
    const h = hAt(p[0], p[1]);
    box(kit, p[0], p[1], n[0], n[1], 0.12, 0.12, h, h + 0.75, "#7d8186");
  }
  for (let i = 1; i < pts.length; i++) {
    const [ax, ay] = pts[i - 1], [bx, by] = pts[i];
    const a0 = hAt(ax, ay), b0 = hAt(bx, by);
    const q = [V(ax, ay, a0 + 0.45), V(bx, by, b0 + 0.45), V(bx, by, b0 + 0.78), V(ax, ay, a0 + 0.78)];
    kit.quad(...q, "#b7bcc0", [by - ay, 0, bx - ax]);
    kit.quad(...q, "#b7bcc0", [ay - by, 0, ax - bx]);
  }
}
// Solid concrete parapet along a bridge edge (side: which way is outward).
function parapetWall(kit, pts, hAt, side) {
  const nn = normals(pts), H = 1.0, T = 0.3;
  for (let i = 1; i < pts.length; i++) {
    const P = (j, off, dh) => V(pts[j][0] + nn[j][0] * off * side, pts[j][1] + nn[j][1] * off * side, hAt(j) + dh);
    const out = [nn[i][0] * side, 0, -nn[i][1] * side];
    kit.quad(P(i - 1, 0, -DECK_THICK), P(i, 0, -DECK_THICK), P(i, 0, H), P(i - 1, 0, H), "#c2bcb0", out);
    kit.quad(P(i - 1, -T, 0), P(i, -T, 0), P(i, -T, H), P(i - 1, -T, H), "#b3ada1", out.map((v) => -v));
    kit.quad(P(i - 1, -T, H), P(i, -T, H), P(i, 0, H), P(i - 1, 0, H), "#d2ccc0", [0, 1, 0]);
  }
}
// Light railing (posts and a handrail) along a footbridge edge.
function railing(kit, pts, hAt) {
  for (let i = 0; i < pts.length; i++) beam(kit, V(pts[i][0], pts[i][1], hAt(i)), V(pts[i][0], pts[i][1], hAt(i) + 1.1), 0.07, "#5c6166");
  for (let i = 1; i < pts.length; i++) {
    beam(kit, V(pts[i - 1][0], pts[i - 1][1], hAt(i - 1) + 1.1), V(pts[i][0], pts[i][1], hAt(i) + 1.1), 0.06, "#5c6166");
    beam(kit, V(pts[i - 1][0], pts[i - 1][1], hAt(i - 1) + 0.55), V(pts[i][0], pts[i][1], hAt(i) + 0.55), 0.04, "#5c6166");
  }
}
// Steel through-truss along a railway bridge: verticals, diagonals, top chords and cross braces.
function truss(kit, d, width, H) {
  const pts = resample(d.pts, 6), nn = normals(pts);
  const hs = pts.map((p) => deckAt(d, p));
  const P = (i, side, dh) => V(pts[i][0] + nn[i][0] * side * width / 2, pts[i][1] + nn[i][1] * side * width / 2, hs[i] + dh);
  const steel = "#6d7a84";
  for (let i = 0; i < pts.length; i++) {
    for (const side of [-1, 1]) {
      beam(kit, P(i, side, 0), P(i, side, H), 0.3, steel);
      if (i > 0) {
        beam(kit, P(i - 1, side, H), P(i, side, H), 0.35, steel);
        beam(kit, P(i - 1, side, 0.3), P(i, side, 0.3), 0.35, steel);
        beam(kit, i % 2 ? P(i - 1, side, 0) : P(i - 1, side, H), i % 2 ? P(i, side, H) : P(i, side, 0), 0.22, steel);
      }
    }
    beam(kit, P(i, -1, H), P(i, 1, H), 0.2, steel);
  }
}
function deckAt(d, p) {
  let best = Infinity, h = d.h[0];
  for (let i = 0; i < d.pts.length; i++) {
    const dd = Math.hypot(d.pts[i][0] - p[0], d.pts[i][1] - p[1]);
    if (dd < best) { best = dd; h = d.h[i]; }
  }
  return h;
}
// Bridge pier: a column with a cap beam across the deck (hammerhead) for roads and railways,
// a slim round-ish post for footbridges.
function pier(kit, p, ux, uy, g0, top, width, w) {
  if (w.path) { box(kit, p[0], p[1], ux, uy, 0.45, 0.45, g0, top, "#a9a397"); return; }
  const capH = 1.0, col = Math.min(2.2, Math.max(1.2, width * 0.12));
  box(kit, p[0], p[1], ux, uy, col, col * 1.4, g0 - 0.2, top - capH, "#b5aea2");
  box(kit, p[0], p[1], -uy, ux, width * 0.8, col * 1.2, top - capH, top, "#a9a397");
}

// Instanced street lights by style: cobra-head on main roads, tall masts on motorways, lantern
// posts on residential and pedestrian streets.
function addLights(group, keep, lights) {
  const models = { cobra: lightModel(9, 2.2, false), mast: lightModel(13, 3, false), post: lightModel(4.5, 0, true) };
  const reach = { cobra: [2.45, 10], mast: [3.25, 15], post: [0, 6] };      // arm to the lamp, radius of its pool
  const pools = [];
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0), one = new THREE.Vector3(1, 1, 1);
  for (const [style, geo] of Object.entries(models)) {
    const list = lights.filter((l) => l.style === style).slice(0, 4000);
    keep(geo);
    if (!list.length) continue;
    const mesh = new THREE.InstancedMesh(geo, keep(lampMaterial()), list.length);
    list.forEach((l, i) => mesh.setMatrixAt(i, m.compose(new THREE.Vector3(l.x, l.h, -l.y), q.setFromAxisAngle(up, l.angle), one)));
    group.add(mesh);
    const [arm, r] = reach[style];
    for (const l of list) pools.push({ x: l.x + Math.cos(l.angle) * arm, y: l.y + Math.sin(l.angle) * arm, h: l.h, r });
  }
  // The pools of light they cast on the ground at night (one flat glow each, added to what's there).
  if (pools.length) {
    const geo = keep(new THREE.PlaneGeometry(2, 2).rotateX(-Math.PI / 2));
    const mesh = new THREE.InstancedMesh(geo, poolMaterial(), pools.length);
    const s = new THREE.Vector3();
    pools.forEach((p, i) => mesh.setMatrixAt(i, m.compose(new THREE.Vector3(p.x, p.h + 0.12, -p.y), q.identity(), s.set(p.r, 1, p.r))));
    mesh.renderOrder = 3;
    mesh.frustumCulled = false;
    group.add(mesh);
  }
}
// Street lights: the lamps (their pale parts) glow as it gets dark.
function lampMaterial() {
  const mat = new THREE.MeshLambertMaterial({ vertexColors: true });
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uNight = NIGHT;
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", "#include <common>\nuniform float uNight;")
      .replace("#include <emissivemap_fragment>", `#include <emissivemap_fragment>
        float lamp = step(0.8, vColor.r) * step(0.7, vColor.g) * step(0.45, vColor.b);
        totalEmissiveRadiance += vec3(1.0, 0.86, 0.6) * lamp * uNight * 1.6;`);
  };
  mat.customProgramCacheKey = () => "street-lamp-v1";
  return mat;
}
// One material for every pool of light (never disposed with an area, so it isn't rebuilt for
// each chunk); hidden by day. nightGlow(n) sets it from the sky.
let pools = null;
function poolMaterial() {
  if (pools) return pools;
  const c = document.createElement("canvas");
  c.width = c.height = 64;
  const g = c.getContext("2d"), grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  grad.addColorStop(0, "rgba(255,255,255,1)"); grad.addColorStop(0.45, "rgba(255,255,255,0.45)"); grad.addColorStop(1, "rgba(255,255,255,0)");
  g.fillStyle = grad; g.fillRect(0, 0, 64, 64);
  const tex = new THREE.CanvasTexture(c);
  pools = new THREE.MeshBasicMaterial({ map: tex, color: "#ffc977", transparent: true, opacity: 0, blending: THREE.AdditiveBlending,
    depthWrite: false, fog: false, visible: false });
  return pools;
}
export function nightGlow(n) {
  const mat = poolMaterial();
  mat.opacity = Math.min(1, n) * 0.38;
  mat.visible = n > 0.02;
}
// One street light at the origin, its arm reaching along +x.
function lightModel(H, arm, lantern) {
  const b = new Builder();
  box(b, 0, 0, 1, 0, 0.4, 0.4, 0, 0.5, "#9c978d");
  const pole = lantern ? "#2f3b36" : "#8d9196";
  beam(b, V(0, 0, 0.5), V(0, 0, H), lantern ? 0.13 : 0.2, pole);
  if (lantern) {
    box(b, 0, 0, 1, 0, 0.36, 0.36, H, H + 0.55, "#f3e6c2", "#f3e6c2");
    box(b, 0, 0, 1, 0, 0.5, 0.5, H + 0.55, H + 0.65, pole);
  } else {
    beam(b, V(0, 0, H - 0.3), V(arm, 0, H + 0.15), 0.11, pole);
    box(b, arm + 0.25, 0, 1, 0, 0.75, 0.3, H, H + 0.22, "#9aa0a6");
    box(b, arm + 0.25, 0, 1, 0, 0.5, 0.2, H - 0.05, H, "#fff3cf");
  }
  return b.geometry();
}

// Junctions between roads: points where three or more road ends meet (a road passing through
// counts twice), with the half-width of the widest road there. Returns near(p): within it.
function junctions(roads) {
  const deg = new Map();
  for (const l of roads) {
    const half = l.way.total / 2;
    l.pts.forEach(([x, y], i) => {
      const k = `${Math.round(x * 2)},${Math.round(y * 2)}`;
      const e = deg.get(k) || { x, y, n: 0, r: 0 };
      e.n += i === 0 || i === l.pts.length - 1 ? 1 : 2;
      e.r = Math.max(e.r, half);
      deg.set(k, e);
    });
  }
  const grid = new Map();
  for (const e of deg.values()) {
    if (e.n < 3) continue;
    const k = `${Math.floor(e.x / 30)},${Math.floor(e.y / 30)}`;
    if (!grid.has(k)) grid.set(k, []);
    grid.get(k).push(e);
  }
  return ([x, y]) => {
    for (let gx = Math.floor(x / 30) - 1; gx <= Math.floor(x / 30) + 1; gx++) for (let gy = Math.floor(y / 30) - 1; gy <= Math.floor(y / 30) + 1; gy++) {
      for (const e of grid.get(`${gx},${gy}`) || []) if (Math.hypot(e.x - x, e.y - y) < e.r + 2.5) return true;
    }
    return false;
  };
}
// Clearance needed over a point for lines at ground level crossing it (not running along `dir`).
function crossingIndex(ways) {
  const segs = [], grid = new Map(), C = 25;
  for (const l of ways) {
    const w = l.way, half = (w.rail ? w.bed : w.carriage ?? w.lane) / 2 + 1;
    const need = w.rail ? 5.5 : w.path ? 3 : 5;
    for (let i = 1; i < l.pts.length; i++) {
      const [ax, ay] = l.pts[i - 1], [bx, by] = l.pts[i], k = segs.push({ ax, ay, bx, by, half, need }) - 1;
      for (let gx = Math.floor((Math.min(ax, bx) - half) / C); gx <= Math.floor((Math.max(ax, bx) + half) / C); gx++) {
        for (let gy = Math.floor((Math.min(ay, by) - half) / C); gy <= Math.floor((Math.max(ay, by) + half) / C); gy++) {
          const key = `${gx},${gy}`;
          if (!grid.has(key)) grid.set(key, []);
          grid.get(key).push(k);
        }
      }
    }
  }
  return ([x, y], dir) => {
    let need = 0;
    for (const k of grid.get(`${Math.floor(x / C)},${Math.floor(y / C)}`) || []) {
      const s = segs[k];
      if (s.need <= need || segDist(x, y, s) > s.half) continue;
      const l = Math.hypot(s.bx - s.ax, s.by - s.ay) || 1;
      if (Math.abs(((s.bx - s.ax) * dir[0] + (s.by - s.ay) * dir[1]) / l) > 0.8) continue;   // runs along the bridge
      need = s.need;
    }
    return need;
  };
}

// Is a point on any ground-level way (road with its sidewalks, railway bed, path), plus a margin?
function wayIndex(ways) {
  const grid = new Map(), C = 25;
  for (const l of ways) for (let i = 1; i < l.pts.length; i++) {
    const [ax, ay] = l.pts[i - 1], [bx, by] = l.pts[i], w = l.way, half = (w.rail ? w.bed : w.total ?? w.lane) / 2;
    for (let gx = Math.floor((Math.min(ax, bx) - half) / C); gx <= Math.floor((Math.max(ax, bx) + half) / C); gx++) {
      for (let gy = Math.floor((Math.min(ay, by) - half) / C); gy <= Math.floor((Math.max(ay, by) + half) / C); gy++) {
        const k = `${gx},${gy}`;
        if (!grid.has(k)) grid.set(k, []);
        grid.get(k).push({ ax, ay, bx, by, half });
      }
    }
  }
  return ([x, y], margin = 0) => (grid.get(`${Math.floor(x / C)},${Math.floor(y / C)}`) || []).some((s) => segDist(x, y, s) < s.half + margin);
}

// Is a point on a road's carriageway (plus a margin)?
function roadIndex(roads) {
  const grid = new Map(), C = 25;
  for (const l of roads) for (let i = 1; i < l.pts.length; i++) {
    const [ax, ay] = l.pts[i - 1], [bx, by] = l.pts[i], half = l.way.carriage / 2;
    for (let gx = Math.floor((Math.min(ax, bx) - half) / C); gx <= Math.floor((Math.max(ax, bx) + half) / C); gx++) {
      for (let gy = Math.floor((Math.min(ay, by) - half) / C); gy <= Math.floor((Math.max(ay, by) + half) / C); gy++) {
        const k = `${gx},${gy}`;
        if (!grid.has(k)) grid.set(k, []);
        grid.get(k).push({ ax, ay, bx, by, half });
      }
    }
  }
  return ([x, y], margin = 0) => (grid.get(`${Math.floor(x / C)},${Math.floor(y / C)}`) || []).some((s) => segDist(x, y, s) < s.half + margin);
}
function segDist(x, y, { ax, ay, bx, by }) {
  const vx = bx - ax, vy = by - ay, l2 = vx * vx + vy * vy || 1;
  const t = Math.max(0, Math.min(1, ((x - ax) * vx + (y - ay) * vy) / l2));
  return Math.hypot(ax + t * vx - x, ay + t * vy - y);
}
// Where footpaths cross streets: the crossing point, the street's direction and type.
function crossings(paths, streets) {
  const segs = [];
  for (const l of streets) for (let i = 1; i < l.pts.length; i++) segs.push({ a: l.pts[i - 1], b: l.pts[i], road: l.way });
  const grid = new Map(), C = 40;
  segs.forEach((s, i) => {
    for (let gx = Math.floor(Math.min(s.a[0], s.b[0]) / C); gx <= Math.floor(Math.max(s.a[0], s.b[0]) / C); gx++) {
      for (let gy = Math.floor(Math.min(s.a[1], s.b[1]) / C); gy <= Math.floor(Math.max(s.a[1], s.b[1]) / C); gy++) {
        const k = `${gx},${gy}`;
        if (!grid.has(k)) grid.set(k, []);
        grid.get(k).push(i);
      }
    }
  });
  const out = [];
  for (const l of paths) for (let i = 1; i < l.pts.length; i++) {
    const p = l.pts[i - 1], q = l.pts[i], seen = new Set();
    for (let gx = Math.floor(Math.min(p[0], q[0]) / C); gx <= Math.floor(Math.max(p[0], q[0]) / C); gx++) {
      for (let gy = Math.floor(Math.min(p[1], q[1]) / C); gy <= Math.floor(Math.max(p[1], q[1]) / C); gy++) {
        for (const j of grid.get(`${gx},${gy}`) || []) {
          if (seen.has(j)) continue;
          seen.add(j);
          const s = segs[j], x = intersect(p, q, s.a, s.b);
          if (!x) continue;
          const l2 = Math.hypot(s.b[0] - s.a[0], s.b[1] - s.a[1]) || 1;
          if (!out.some((o) => Math.hypot(o.p[0] - x[0], o.p[1] - x[1]) < 5)) {
            out.push({ p: x, u: [(s.b[0] - s.a[0]) / l2, (s.b[1] - s.a[1]) / l2], road: s.road });
          }
        }
      }
    }
  }
  return out;
}
function intersect(p, q, a, b) {
  const r = [q[0] - p[0], q[1] - p[1]], s = [b[0] - a[0], b[1] - a[1]];
  const d = r[0] * s[1] - r[1] * s[0];
  if (Math.abs(d) < 1e-9) return null;
  const t = ((a[0] - p[0]) * s[1] - (a[1] - p[1]) * s[0]) / d, u = ((a[0] - p[0]) * r[1] - (a[1] - p[1]) * r[0]) / d;
  return t >= 0 && t <= 1 && u >= 0 && u <= 1 ? [p[0] + t * r[0], p[1] + t * r[1]] : null;
}
// Zebra crossing: bars along the street, 0.5 m wide every metre, across its carriageway, 3 m deep.
function zebra({ p, u, road }, hAt) {
  const pos = [], n = [-u[1], u[0]], half = road.carriage / 2 - 0.3;
  for (let o = -half; o + 0.5 <= half; o += 1) {
    const c = (s, t) => { const x = p[0] + u[0] * s + n[0] * t, y = p[1] + u[1] * s + n[1] * t; return [x, hAt(x, y), -y]; };
    const A = c(-1.5, o), B = c(1.5, o), Cc = c(1.5, o + 0.5), D = c(-1.5, o + 0.5);
    pos.push(...A, ...B, ...Cc, ...A, ...Cc, ...D);
  }
  return pos.length ? upGeometry(pos) : null;
}
// Points every `every` m along a line (starting `start` m in), with the line's left normal there.
function along(pts, every, start) {
  const out = [];
  let next = start, run = 0;
  for (let i = 1; i < pts.length; i++) {
    const [ax, ay] = pts[i - 1], [bx, by] = pts[i];
    const l = Math.hypot(bx - ax, by - ay);
    if (!l) continue;
    const n = [-(by - ay) / l, (bx - ax) / l];
    while (next <= run + l) {
      const t = (next - run) / l;
      out.push({ p: [ax + (bx - ax) * t, ay + (by - ay) * t], n });
      next += every;
    }
    run += l;
  }
  return out;
}
// Split a line into the stretches where keep(point) holds.
function runs(pts, keepPt) {
  const out = [];
  let cur = [];
  for (const p of pts) {
    if (keepPt(p)) cur.push(p);
    else { if (cur.length > 1) out.push(cur); cur = []; }
  }
  if (cur.length > 1) out.push(cur);
  return out;
}
// Curb face: a vertical strip along a line from the road up to the sidewalk, facing the road.
function curb(pts, hAt, height, side) {
  if (pts.length < 2) return null;
  const pos = [], nrm = [];
  for (let i = 1; i < pts.length; i++) {
    const [ax, ay] = pts[i - 1], [bx, by] = pts[i];
    const l = Math.hypot(bx - ax, by - ay) || 1;
    const ha = hAt(ax, ay), hb = hAt(bx, by);
    // Both windings, so it shows whichever way the line runs; lit as facing the road.
    pos.push(ax, ha, -ay, bx, hb, -by, bx, hb + height, -by, ax, ha, -ay, bx, hb + height, -by, ax, ha + height, -ay);
    pos.push(ax, ha, -ay, bx, hb + height, -by, bx, hb, -by, ax, ha, -ay, ax, ha + height, -ay, bx, hb + height, -by);
    const nx = (by - ay) / l * side, nz = (bx - ax) / l * side;   // toward the road
    for (let k = 0; k < 12; k++) nrm.push(nx, 0, nz);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("normal", new THREE.Float32BufferAttribute(nrm, 3));
  return g;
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
function buildDecks(bridges, inside, ground, clearance = () => 0) {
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

  // A deck's height: the line between the ground at its two real ends (so it spans a valley
  // level), lifted where something passes underneath to clear it (water 2.5 m, paths 3 m, roads
  // 5 m, railways 5.5 m, plus the deck), with ramps no steeper than a road (7%), path (10%) or
  // railway (3%) allows, and coming down to meet the ground at the real ends. Upper layers of
  // stacked interchanges go a storey higher each.
  const heightFn = new Map();   // root -> h(point)
  for (const b of pieces) {
    const r = root(pieces.indexOf(b));
    if (heightFn.has(r)) continue;
    const mates = pieces.filter((_, i) => root(i) === r);
    const real = mates.flatMap((m) => ends(m).filter((e) => isRealEnd(e, m, mates)));
    const grade = b.way?.rail ? 0.03 : b.way?.path ? 0.1 : 0.07;
    const extra = (b.H / DECK - 1) * DECK;
    let line = (p) => ground(p);
    if (real.length >= 2) {
      // The two real ends furthest apart.
      let a = real[0], c = real[1], far = -1;
      for (const x of real) for (const y of real) { const d = dist(x, y); if (d > far) { far = d; a = x; c = y; } }
      const ga = ground(a), gc = ground(c), vx = c[0] - a[0], vy = c[1] - a[1], l2 = vx * vx + vy * vy || 1;
      line = (p) => ga + (gc - ga) * Math.max(0, Math.min(1, ((p[0] - a[0]) * vx + (p[1] - a[1]) * vy) / l2));
    }
    // Points along the bridge that need clearing, and the height they need.
    const needs = [];
    for (const m of mates) {
      for (let i = 0; i < m.pts.length; i++) {
        const p = m.pts[i], q = m.pts[Math.min(m.pts.length - 1, i + 1)], o = m.pts[Math.max(0, i - 1)];
        const dl = Math.hypot(q[0] - o[0], q[1] - o[1]) || 1;
        const c = clearance(p, [(q[0] - o[0]) / dl, (q[1] - o[1]) / dl]);
        if (c > 0 || extra > 0) needs.push({ p, h: ground(p) + c + extra + (c > 0 ? DECK_THICK : 0) });
      }
    }
    heightFn.set(r, (p) => {
      let h = Math.max(line(p), ground(p)) + 0.35;
      for (const n of needs) h = Math.max(h, n.h - grade * dist(p, n.p));
      // Down to the ground at the real ends.
      for (const e of real) h = Math.min(h, ground(e) + 0.2 + grade * dist(p, e));
      return h;
    });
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
        const d = { pts, cls: b.cls, way: b.way, cum: rc, from: rc[0], to: rc[rc.length - 1], h: rc.map(hAt), hAt };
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
// Dashed line: `dash` m dashes every `every` m. hAt(x, y, i, t): height at a point t of the way
// along the segment ending at vertex i.
function dashes(pts, width, hAt, dash = 3, every = 9) {
  const pos = [], half = width / 2;
  let carry = 0;
  for (let i = 1; i < pts.length; i++) {
    const [ax, ay] = pts[i - 1], [bx, by] = pts[i];
    const l = Math.hypot(bx - ax, by - ay);
    if (!l) continue;
    const ux = (bx - ax) / l, uy = (by - ay) / l, nx = -uy * half, ny = ux * half;
    for (let s = carry; s < l; s += every) {
      const e = Math.min(l, s + dash);
      const x0 = ax + ux * s, y0 = ay + uy * s, x1 = ax + ux * e, y1 = ay + uy * e;
      const h0 = hAt(x0, y0, i, s / l), h1 = hAt(x1, y1, i, e / l);
      pos.push(x0 + nx, h0, -(y0 + ny), x0 - nx, h0, -(y0 - ny), x1 + nx, h1, -(y1 + ny),
        x1 + nx, h1, -(y1 + ny), x0 - nx, h0, -(y0 - ny), x1 - nx, h1, -(y1 - ny));
      carry = s + every - l;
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
