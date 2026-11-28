// Parametric plants for the 3D view: trees, palms, shrubs, grass and flowers, generated from
// species parameters with a seeded random sequence. The approach follows open-source procedural
// tree generators on GitHub (ez-tree, proctree.js) and grass demos, rewritten for this map:
//   1. grow a skeleton: a trunk, then branches level by level; each level has its own table of
//      child count, angle, start along the parent, length, taper and gnarliness, plus a pull up
//      or down (force) that bends thin branches more; children are spread evenly along the parent
//      at shuffled angles, so crowns look full but not regular;
//   2. mesh it: tapered tubes for wood, low-poly leaf clumps (or conifer tiers, palm fronds,
//      column crowns) at the twigs, coloured per vertex;
//   3. each vertex carries a sway weight (0 at the root, 1 at leaf tips) that the wind shader uses,
//      so trees and grass move in the wind while their bases stay put.
// Every species is a parameter schema (as with the buildings, in the spirit of Polyfork); a few
// variants are grown per species and placed many times, each turned, scaled and tinted.
import * as THREE from "three";
import { Builder } from "./mesh3d.js";
import { resolve, seeded } from "./classify3d.js";

// ---------- species ----------
// form: broadleaf (branching skeleton + leaf clumps), conifer (stacked tiers), column (a tall
// flame-shaped crown), palm (a curved trunk and arching fronds), bush, juniper.
// Broadleaf per-level tables (index = level of the branch being made: 1, 2):
//   children (per parent), angle (degrees from the parent), start (fraction along the parent
//   where children begin), length (fraction of the parent), gnarl (random bend per section),
//   force (pull up +, down -). trunk: fraction of the height before the crown; radius: trunk
//   radius as a fraction of the height. clump: leaf clump size (fraction of height) and squash
//   (height/width); hang: clumps hang below the twig (weeping).
export const SPECIES = {
  oak: {
    label: "Oak", form: "broadleaf", height: { type: "range", min: 10, max: 17 },
    trunk: 0.32, radius: 0.04, gnarl0: 0.1, children: [6, 4], angle: [58, 45], start: [0.35, 0.3], length: [0.62, 0.5],
    gnarl: [0.22, 0.3], force: [0.01, 0.0], clump: [0.17, 0.75], bark: "#5b4a3b", leaves: ["#4c7436", "#58823d", "#456b33", "#5f8a45"],
  },
  maple: {
    label: "Maple", form: "broadleaf", height: { type: "range", min: 9, max: 15 },
    trunk: 0.3, radius: 0.032, gnarl0: 0.06, children: [6, 4], angle: [48, 42], start: [0.3, 0.35], length: [0.6, 0.48],
    gnarl: [0.14, 0.22], force: [0.03, 0.02], clump: [0.18, 0.85], bark: "#5e5246", leaves: ["#4f7d38", "#5e8c3c", "#6a9440", "#4a7433"],
  },
  plane: {
    label: "Plane tree", form: "broadleaf", height: { type: "range", min: 12, max: 20 },
    trunk: 0.38, radius: 0.033, gnarl0: 0.05, children: [5, 4], angle: [45, 40], start: [0.4, 0.3], length: [0.58, 0.5],
    gnarl: [0.12, 0.2], force: [0.04, 0.02], clump: [0.15, 0.8], bark: "#a59a83", mottle: "#7f7a68", leaves: ["#5a8a3e", "#66963f", "#507f39"],
  },
  ash: {
    label: "Ash", form: "broadleaf", height: { type: "range", min: 10, max: 18 },
    trunk: 0.4, radius: 0.028, gnarl0: 0.06, children: [5, 4], angle: [40, 40], start: [0.35, 0.3], length: [0.55, 0.45],
    gnarl: [0.15, 0.22], force: [0.05, 0.02], clump: [0.14, 0.8], bark: "#6d675c", leaves: ["#5b8a40", "#6a9446", "#527f3a"],
  },
  birch: {
    label: "Birch", form: "broadleaf", height: { type: "range", min: 10, max: 16 },
    trunk: 0.45, radius: 0.022, gnarl0: 0.05, children: [6, 3], angle: [35, 35], start: [0.3, 0.3], length: [0.45, 0.45],
    gnarl: [0.12, 0.2], force: [0.03, -0.02], clump: [0.11, 1.0], bark: "#e4e0d6", mottle: "#3a3833", leaves: ["#7aa64a", "#87b052", "#6f9c45"],
  },
  poplar: {
    label: "Poplar", form: "column", height: { type: "range", min: 14, max: 24 },
    trunk: 0.12, radius: 0.02, width: 0.17, bark: "#6a6458", leaves: ["#5f8f41", "#6b9a47", "#567f3b"],
  },
  willow: {
    label: "Willow", form: "broadleaf", height: { type: "range", min: 8, max: 13 },
    trunk: 0.28, radius: 0.045, gnarl0: 0.12, children: [6, 4], angle: [65, 50], start: [0.4, 0.3], length: [0.6, 0.55],
    gnarl: [0.2, 0.25], force: [0.0, -0.06], clump: [0.16, 1.5], hang: true, bark: "#5a5145", leaves: ["#8aa858", "#7e9e50", "#95b062"],
  },
  pine: {
    label: "Scots pine", form: "broadleaf", height: { type: "range", min: 14, max: 22 },
    trunk: 0.62, radius: 0.025, gnarl0: 0.07, children: [5, 3], angle: [55, 45], start: [0.7, 0.4], length: [0.35, 0.5],
    gnarl: [0.2, 0.25], force: [0.03, 0.03], clump: [0.13, 0.5], bark: "#8a5a3c", leaves: ["#3d5f34", "#45683a", "#36552f"],
  },
  stonePine: {
    label: "Umbrella pine", form: "broadleaf", height: { type: "range", min: 10, max: 16 },
    trunk: 0.5, radius: 0.035, gnarl0: 0.12, children: [5, 4], angle: [62, 55], start: [0.75, 0.45], length: [0.5, 0.5],
    gnarl: [0.15, 0.2], force: [0.0, 0.02], clump: [0.16, 0.38], bark: "#7a5038", leaves: ["#41633a", "#4a6d3e", "#3a5a34"],
  },
  spruce: {
    label: "Spruce", form: "conifer", height: { type: "range", min: 12, max: 24 },
    radius: 0.022, width: 0.24, tiers: 9, droop: 0.35, bark: "#5a4636", leaves: ["#2f4f35", "#35573a", "#2a4630"],
  },
  fir: {
    label: "Fir", form: "conifer", height: { type: "range", min: 8, max: 16 },
    radius: 0.025, width: 0.3, tiers: 7, droop: 0.2, bark: "#5e4a3a", leaves: ["#3a5f3b", "#426a40", "#35563a"],
  },
  cypress: {
    label: "Cypress", form: "column", height: { type: "range", min: 9, max: 17 },
    trunk: 0.06, radius: 0.018, width: 0.1, bark: "#5e4a3a", leaves: ["#34502f", "#3b5834", "#2f4a2b"],
  },
  olive: {
    label: "Olive", form: "broadleaf", height: { type: "range", min: 4, max: 7 },
    trunk: 0.3, radius: 0.07, gnarl0: 0.3, twist: 0.4, children: [4, 4], angle: [55, 45], start: [0.6, 0.3], length: [0.7, 0.5],
    gnarl: [0.3, 0.3], force: [0.0, 0.0], clump: [0.22, 0.65], bark: "#6f665a", leaves: ["#7d8b64", "#88956d", "#73805c"],
  },
  acacia: {
    label: "Umbrella acacia", form: "broadleaf", height: { type: "range", min: 6, max: 11 },
    trunk: 0.3, radius: 0.04, gnarl0: 0.12, children: [4, 4], angle: [38, 55], start: [0.85, 0.5], length: [0.95, 0.55],
    gnarl: [0.15, 0.2], force: [0.02, 0.0], clump: [0.2, 0.28], bark: "#5e4d3d", leaves: ["#5f7a3a", "#6b8440", "#566f35"],
  },
  eucalyptus: {
    label: "Eucalyptus", form: "broadleaf", height: { type: "range", min: 16, max: 30 },
    trunk: 0.55, radius: 0.02, gnarl0: 0.1, children: [5, 3], angle: [32, 40], start: [0.45, 0.4], length: [0.45, 0.5],
    gnarl: [0.2, 0.25], force: [0.03, -0.02], clump: [0.09, 1.2], bark: "#d2c6b0", mottle: "#9b8c76", leaves: ["#6f8a63", "#7a946b", "#66805c"],
  },
  tropical: {
    label: "Tropical shade tree", form: "broadleaf", height: { type: "range", min: 9, max: 16 },
    trunk: 0.3, radius: 0.045, gnarl0: 0.1, children: [6, 5], angle: [62, 50], start: [0.4, 0.3], length: [0.62, 0.5],
    gnarl: [0.15, 0.22], force: [0.0, 0.0], clump: [0.17, 0.6], bark: "#6a5a4a", leaves: ["#2f6b2f", "#377837", "#2a6230", "#3f7f35"],
  },
  palm: {
    label: "Palm", form: "palm", height: { type: "range", min: 7, max: 16 },
    radius: 0.022, lean: { type: "range", min: 0.05, max: 0.35 }, fronds: { type: "range", min: 9, max: 14 }, frond: 0.33,
    bark: "#8c7a62", rings: "#6f604c", leaves: ["#4f7d2f", "#5a8a35", "#678f3a"], dead: "#8f7a4f",
  },
  datePalm: {
    label: "Date palm", form: "palm", height: { type: "range", min: 8, max: 15 },
    radius: 0.03, lean: { type: "range", min: 0, max: 0.08 }, fronds: { type: "range", min: 14, max: 20 }, frond: 0.3, stiff: true,
    bark: "#8a7356", rings: "#6b5a43", leaves: ["#6f8a55", "#7a9460", "#66804d"], dead: "#9a8458",
  },
  bush: {
    label: "Bush", form: "bush", height: { type: "range", min: 0.9, max: 2.2 },
    bark: "#5b4a3b", leaves: ["#4c7436", "#58823d", "#4a6d38", "#62883f"],
  },
  dryBush: {
    label: "Dry-country bush", form: "bush", height: { type: "range", min: 0.7, max: 1.8 }, sparse: true,
    bark: "#6a5a48", leaves: ["#7d8656", "#8a8f5e", "#727b4e"],
  },
  juniper: {
    label: "Juniper", form: "conifer", height: { type: "range", min: 1.2, max: 3.5 },
    radius: 0.05, width: 0.45, tiers: 3, droop: 0.1, bark: "#5a4636", leaves: ["#3c5a3e", "#45664a"],
  },
};

// ---------- small vector helpers (scene axes: x, y up, z) ----------
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mul = (a, k) => [a[0] * k, a[1] * k, a[2] * k];
const len = (a) => Math.hypot(a[0], a[1], a[2]);
const unit = (a) => { const l = len(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const lerp3 = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
function frame(dir) {
  const ref = Math.abs(dir[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
  const u = unit(cross(dir, ref));
  return [u, cross(dir, u)];
}
// A direction `deg` degrees away from `dir`, turned `az` around it.
function tilt(dir, deg, az) {
  const [u, v] = frame(dir), a = deg * Math.PI / 180;
  const side = add(mul(u, Math.cos(az)), mul(v, Math.sin(az)));
  return unit(add(mul(dir, Math.cos(a)), mul(side, Math.sin(a))));
}
const pick = (list, rnd) => list[Math.floor(rnd() * list.length)];
function shade(hex, k) { return `#${new THREE.Color(hex).multiplyScalar(k).getHexString()}`; }

// ---------- primitives ----------
// A tube along points (each { p, r, sway }), `sides` around, coloured per ring.
function tube(b, rings, sides, color) {
  const loops = rings.map(({ p, r, d }) => {
    const [u, v] = frame(d);
    return Array.from({ length: sides }, (_, k) => {
      const a = (k / sides) * Math.PI * 2;
      return add(p, add(mul(u, Math.cos(a) * r), mul(v, Math.sin(a) * r)));
    });
  });
  for (let i = 1; i < loops.length; i++) {
    const A = loops[i - 1], B = loops[i], c = typeof color === "function" ? color(i) : color;
    for (let k = 0; k < sides; k++) {
      const k2 = (k + 1) % sides;
      const out = add(add(A[k], A[k2]), mul(rings[i - 1].p, -2));
      b.set({ aSway: rings[i - 1].sway }); b.tri(A[k], A[k2], B[k2], c, out);
      b.set({ aSway: rings[i].sway }); b.tri(A[k], B[k2], B[k], c, out);
    }
  }
}
// Unit icosahedron (20 faces), for leaf clumps.
const ICO = (() => {
  const g = new THREE.IcosahedronGeometry(1, 0), p = g.attributes.position.array, out = [];
  for (let i = 0; i < p.length; i += 9) out.push([[p[i], p[i + 1], p[i + 2]], [p[i + 3], p[i + 4], p[i + 5]], [p[i + 6], p[i + 7], p[i + 8]]]);
  g.dispose();
  return out;
})();
// A leaf clump: a lumpy low-poly blob, darker underneath. The same corner gets the same bump on
// every face, so the blob has no cracks.
function clump(b, c, rx, ry, rz, color, rnd, sway) {
  const bump = new Map(), seed = rnd() * 1000;
  const at = (v) => {
    const k = v.map((x) => x.toFixed(3)).join();
    if (!bump.has(k)) bump.set(k, 0.8 + 0.4 * Math.abs(Math.sin(seed + v[0] * 12.9 + v[1] * 78.2 + v[2] * 37.7)));
    const s = bump.get(k);
    return [c[0] + v[0] * rx * s, c[1] + v[1] * ry * s, c[2] + v[2] * rz * s];
  };
  b.set({ aSway: sway });
  for (const f of ICO) {
    const mid = mul(add(add(f[0], f[1]), f[2]), 1 / 3);
    const tone = mid[1] < -0.2 ? 0.72 : mid[1] > 0.4 ? 1.08 : 0.92 + rnd() * 0.12;
    b.tri(at(f[0]), at(f[1]), at(f[2]), shade(color, tone), mid);
  }
}

// ---------- growing ----------
// Broadleaf (and pine) skeleton: a trunk, two levels of branches, leaf clumps at the twigs.
function broadleaf(b, S, H, rnd, lowB) {
  const clumps = [];
  const leaf = () => pick(S.leaves, rnd);
  const bark = (i) => (S.mottle && i % 3 === 1 ? S.mottle : S.bark);
  function grow(p, d, length, r, level) {
    const sections = [5, 4, 3][level], sides = [6, 4, 3][level];
    const gnarl = level === 0 ? S.gnarl0 : S.gnarl[level - 1];
    const force = level === 0 ? 0.02 : S.force[level - 1];
    const rings = [];
    let pos = p, dir = d;
    for (let i = 0; i <= sections; i++) {
      const t = i / sections, rr = Math.max(0.015, r * (1 - 0.65 * t));
      rings.push({ p: pos, r: rr, d: dir, sway: Math.min(1, (pos[1] / H) ** 2 * (0.3 + 0.35 * level)) });
      if (i === sections) break;
      pos = add(pos, mul(dir, length / sections));
      const g = gnarl * Math.max(1, 1 / Math.sqrt(rr * 8));             // thin branches bend more
      dir = unit(add(dir, [(rnd() - 0.5) * 2 * g, force / Math.max(0.2, rr * 4) + (S.twist ? Math.sin(i) * S.twist * 0.1 : 0), (rnd() - 0.5) * 2 * g]));
    }
    tube(b, rings, sides, bark);
    if (level === 2 || (level === 1 && length < H * 0.08)) {
      // Leaf clumps at the tip and part way along.
      for (const t of [1, 0.55]) {
        const q = rings[Math.round(t * (rings.length - 1))];
        const s = H * S.clump[0] * (0.7 + rnd() * 0.5) * (t < 1 ? 0.75 : 1);
        const c = S.hang ? add(q.p, [0, -s * 0.6, 0]) : q.p;
        clumps.push({ c, s });
        clump(b, c, s, s * S.clump[1], s, leaf(), rnd, Math.min(1, q.p[1] / H));
      }
      return;
    }
    const n = S.children[level];
    const slots = Array.from({ length: n }, (_, i) => i).sort(() => rnd() - 0.5);
    const off = rnd();
    for (let k = 0; k < n; k++) {
      const t = S.start[level] + (k + rnd()) / n * (1 - S.start[level]);
      const f = t * (rings.length - 1), i0 = Math.floor(f), i1 = Math.min(rings.length - 1, i0 + 1), w = f - i0;
      const q = lerp3(rings[i0].p, rings[i1].p, w), qd = unit(lerp3(rings[i0].d, rings[i1].d, w));
      const qr = rings[i0].r + (rings[i1].r - rings[i0].r) * w;
      const az = Math.PI * 2 * (off + (slots[k] + (rnd() - 0.5) * 0.6) / n);
      const cd = tilt(qd, S.angle[level] * (0.85 + rnd() * 0.3), az);
      grow(q, cd, length * S.length[level] * (1.1 - 0.4 * (level === 0 ? t - S.start[0] : 0)) * (0.85 + rnd() * 0.3), qr * 0.62, level + 1);
    }
  }
  const trunkLen = H * S.trunk * (1 + (1 - S.start[0]) * 0.8);
  grow([0, 0, 0], unit([(rnd() - 0.5) * 0.06, 1, (rnd() - 0.5) * 0.06]), trunkLen, H * S.radius, 0);
  // Far version: the trunk and four big clumps standing in for the crown's parts.
  if (lowB) {
    const top = H * S.trunk;
    tube(lowB, [{ p: [0, 0, 0], r: H * S.radius, d: [0, 1, 0], sway: 0 }, { p: [0, top, 0], r: H * S.radius * 0.6, d: [0, 1, 0], sway: 0 }], 4, S.bark);
    const byAngle = [...clumps].sort((a, b) => Math.atan2(a.c[2], a.c[0]) - Math.atan2(b.c[2], b.c[0]));
    const k = Math.min(4, byAngle.length), size = Math.ceil(byAngle.length / k);
    for (let i = 0; i < k; i++) {
      const part = byAngle.slice(i * size, (i + 1) * size);
      if (!part.length) continue;
      const c = mul(part.reduce((a, x) => add(a, x.c), [0, 0, 0]), 1 / part.length);
      const spread = Math.max(...part.map((x) => len(add(x.c, mul(c, -1))) + x.s));
      clump(lowB, c, spread * 0.85, spread * 0.85 * S.clump[1], spread * 0.85, S.leaves[i % S.leaves.length], rnd, 0.6);
    }
  }
}
// Conifer: a straight trunk under stacked, drooping tiers that narrow to the top.
function conifer(b, S, H, rnd, lowB) {
  const R = H * S.width, base = H * (S.tiers > 4 ? 0.12 : 0.02);
  const trunk = [{ p: [0, 0, 0], r: H * S.radius, d: [0, 1, 0], sway: 0 }, { p: [0, H * 0.95, 0], r: H * S.radius * 0.3, d: [0, 1, 0], sway: 0.2 }];
  tube(b, trunk, 5, S.bark);
  const tiers = S.tiers, step = (H - base) / tiers;
  const one = (B, y, r, h, color, sides, sway) => {
    const pts = Array.from({ length: sides }, (_, k) => {
      const a = (k / sides) * Math.PI * 2 + rnd() * 0.4, rr = r * (0.85 + rnd() * 0.3);
      return [Math.cos(a) * rr, y - S.droop * r * (0.7 + rnd() * 0.6), Math.sin(a) * rr];
    });
    const apex = [0, y + h, 0], under = [0, y + h * 0.15, 0];
    B.set({ aSway: sway });
    for (let k = 0; k < sides; k++) {
      const a = pts[k], c = pts[(k + 1) % sides], mid = mul(add(a, c), 0.5);
      B.tri(a, c, apex, shade(color, 0.95 + rnd() * 0.12), [mid[0], 0.6, mid[2]]);
      B.tri(a, c, under, shade(color, 0.7), [0, -1, 0]);
    }
  };
  for (let i = 0; i < tiers; i++) {
    const t = i / tiers, y = base + i * step * 0.92, r = R * (1 - t) ** 0.85 * (0.9 + rnd() * 0.2) + H * 0.02;
    one(b, y, r, step * 1.9, pick(S.leaves, rnd), 8, Math.min(1, (y / H) * 0.8));
  }
  if (lowB) {
    tube(lowB, trunk, 4, S.bark);
    one(lowB, base, R, H - base, S.leaves[0], 6, 0.4);
  }
}
// Column: a narrow flame-shaped crown (cypress, poplar).
function column(b, S, H, rnd, lowB) {
  const R = H * S.width, t0 = H * S.trunk;
  tube(b, [{ p: [0, 0, 0], r: H * S.radius, d: [0, 1, 0], sway: 0 }, { p: [0, t0 + 0.5, 0], r: H * S.radius * 0.8, d: [0, 1, 0], sway: 0 }], 5, S.bark);
  const make = (B, rings, sides) => {
    const loops = [];
    for (let i = 0; i <= rings; i++) {
      const t = i / rings, y = t0 + (H - t0) * t;
      const r = R * Math.sin(Math.PI * Math.min(1, t ** 0.75 * 1.02)) * (i === rings ? 0 : 1);
      loops.push(Array.from({ length: sides }, (_, k) => {
        const a = (k / sides) * Math.PI * 2, rr = r * (0.85 + rnd() * 0.3);
        return [Math.cos(a) * rr, y, Math.sin(a) * rr];
      }));
    }
    for (let i = 1; i < loops.length; i++) {
      B.set({ aSway: Math.min(1, i / rings) * 0.9 });
      const color = pick(S.leaves, rnd);
      for (let k = 0; k < sides; k++) {
        const k2 = (k + 1) % sides, A = loops[i - 1], C = loops[i];
        const out = [A[k][0] + A[k2][0], 0.2, A[k][2] + A[k2][2]];
        B.tri(A[k], A[k2], C[k2], shade(color, 0.9 + rnd() * 0.15), out);
        B.tri(A[k], C[k2], C[k], shade(color, 0.9 + rnd() * 0.15), out);
      }
    }
  };
  make(b, 8, 7);
  if (lowB) {
    tube(lowB, [{ p: [0, 0, 0], r: H * S.radius, d: [0, 1, 0], sway: 0 }, { p: [0, t0, 0], r: H * S.radius, d: [0, 1, 0], sway: 0 }], 4, S.bark);
    make(lowB, 3, 5);
  }
}
// Palm: a ringed trunk that leans and curves back up, a crown of arching fronds (and a few dead
// ones hanging), coconuts or dates under the crown.
function palm(b, S, H, rnd, lowB, p) {
  const lean = p.lean, az = rnd() * Math.PI * 2, n = 9;
  const rings = [];
  let pos = [0, 0, 0];
  for (let i = 0; i <= n; i++) {
    const t = i / n, d = unit([Math.cos(az) * lean * (1 - t), 1, Math.sin(az) * lean * (1 - t)]);
    rings.push({ p: pos, r: H * S.radius * (1.25 - 0.4 * t), d, sway: (t * t) * 0.3 });
    pos = add(pos, mul(d, H / n));
  }
  tube(b, rings, 6, (i) => (i % 2 ? S.bark : S.rings));
  const top = rings[n].p;
  const fronds = Math.round(p.fronds), L = H * S.frond;
  const frond = (B, k, count, dead) => {
    const a = (k / count) * Math.PI * 2 + rnd() * 0.3;
    const out = [Math.cos(a), 0, Math.sin(a)];
    const up = dead ? -1.2 : S.stiff ? 0.9 : 0.45 + rnd() * 0.4;
    const color = dead ? S.dead : pick(S.leaves, rnd);
    const segs = 5, side = cross(out, [0, 1, 0]);
    let q = top, d = unit(add(out, [0, up, 0]));
    for (let i = 0; i < segs; i++) {
      const t = (i + 1) / segs, w = L * 0.16 * Math.sin(Math.PI * Math.min(1, t * 0.95 + 0.05));
      const q2 = add(q, mul(d, L / segs));
      const w0 = L * 0.16 * Math.sin(Math.PI * Math.min(1, i / segs * 0.95 + 0.05));
      const fold = (x) => [0, -Math.abs(x) * 0.35, 0];   // leaflets droop from the spine
      const l0 = add(add(q, mul(side, w0)), fold(w0)), r0 = add(add(q, mul(side, -w0)), fold(w0));
      const l1 = add(add(q2, mul(side, w)), fold(w)), r1 = add(add(q2, mul(side, -w)), fold(w));
      B.set({ aSway: dead ? 0.3 : 0.4 + 0.6 * t });
      const c = shade(color, 0.9 + rnd() * 0.15);
      for (const [x, y, z] of [[q, l0, l1], [q, l1, q2], [q, q2, r1], [q, r1, r0]]) { B.tri(x, y, z, c, [0, 1, 0]); B.tri(x, z, y, shade(c, 0.75), [0, -1, 0]); }
      q = q2;
      d = unit(add(d, [0, dead ? -0.3 : S.stiff ? -0.12 : -0.38, 0]));            // fronds arch over
    }
  };
  for (let k = 0; k < fronds; k++) frond(b, k, fronds, false);
  for (let k = 0; k < 3; k++) frond(b, k + 0.5, 3, true);
  b.set({ aSway: 0.3 });
  for (let k = 0; k < 4; k++) clump(b, add(top, [Math.cos(k * 1.6) * 0.35, -0.35, Math.sin(k * 1.6) * 0.35]), 0.18, 0.2, 0.18, S.stiff ? "#a8742f" : "#6b5a2c", rnd, 0.3);
  if (lowB) {
    tube(lowB, [rings[0], rings[Math.floor(n / 2)], rings[n]], 4, S.bark);
    for (let k = 0; k < 6; k++) frond(lowB, k, 6, false);
  }
}
// Bush: a few clumps round the base (sparse: fewer, greyer, with bare twigs between).
function bush(b, S, H, rnd, lowB) {
  const n = S.sparse ? 3 : 4 + Math.floor(rnd() * 3);
  for (let k = 0; k < n; k++) {
    const a = rnd() * Math.PI * 2, d = H * 0.35 * rnd(), s = H * (0.35 + rnd() * 0.25);
    clump(b, [Math.cos(a) * d, s * 0.75, Math.sin(a) * d], s, s * 0.8, s, pick(S.leaves, rnd), rnd, 0.5);
  }
  if (lowB) clump(lowB, [0, H * 0.45, 0], H * 0.6, H * 0.45, H * 0.6, S.leaves[0], rnd, 0.4);
}

// Grow `variants` versions of a species: { hi, lo } geometries (with colour and aSway), each
// standing at the origin, its height in metres.
export function growSpecies(id, variants, seed) {
  const S = SPECIES[id], out = [];
  for (let v = 0; v < variants; v++) {
    const rnd = seeded(seed * 31 + v * 7919 + id.length * 101);
    const p = resolve({ height: S.height, ...(S.lean ? { lean: S.lean, fronds: S.fronds } : {}) }, rnd);
    const hi = new Builder(["aSway"]), lo = new Builder(["aSway"]);
    const H = p.height;
    ({ broadleaf, conifer, column, palm, bush })[S.form === "juniper" ? "conifer" : S.form](hi, S, H, rnd, lo, p);
    out.push({ hi: hi.geometry(), lo: lo.empty ? null : lo.geometry(), height: H });
  }
  return out;
}

// Grass clump geometry: thin blades narrowing to a bent tip (sway 0 at the base, 1 at the tip).
export function grassClump(blades, seed, tall = 1) {
  const b = new Builder(["aSway"]), rnd = seeded(seed);
  for (let k = 0; k < blades; k++) {
    const a = rnd() * Math.PI * 2, d = rnd() * 0.25, x = Math.cos(a) * d, z = Math.sin(a) * d;
    const face = rnd() * Math.PI, w = 0.03 + rnd() * 0.015, h = (0.3 + rnd() * 0.35) * tall;
    const fx = Math.cos(face) * w, fz = Math.sin(face) * w;
    const lean = rnd() * Math.PI * 2, lx = Math.cos(lean) * h * 0.35, lz = Math.sin(lean) * h * 0.35;
    const c = shade("#ffffff", 0.8 + rnd() * 0.25);
    const m = [x + lx * 0.4, h * 0.55, z + lz * 0.4];
    b.set({ aSway: 0 });
    const p0 = [x - fx, 0, z - fz], p1 = [x + fx, 0, z + fz];
    b.set({ aSway: 0.4 });
    const m0 = [m[0] - fx * 0.6, m[1], m[2] - fz * 0.6], m1 = [m[0] + fx * 0.6, m[1], m[2] + fz * 0.6];
    // Base quad and tip triangle, both faces.
    for (const [A, B, C, s] of [[p0, p1, m1, [0, 0.2, 0.2]], [p0, m1, m0, [0, 0.4, 0.4]]]) {
      b.set({ aSway: 0.2 }); b.tri(A, B, C, c); b.tri(A, C, B, shade(c, 0.85));
    }
    b.set({ aSway: 1 });
    const tip = [x + lx, h, z + lz];
    b.tri(m0, m1, tip, c); b.tri(m0, tip, m1, shade(c, 0.85));
  }
  return b.geometry();
}

// Flowers: a few stems with coloured heads.
export function flowerClump(head, seed) {
  const b = new Builder(["aSway"]), rnd = seeded(seed);
  for (let k = 0; k < 5; k++) {
    const a = rnd() * Math.PI * 2, d = rnd() * 0.25, x = Math.cos(a) * d, z = Math.sin(a) * d, h = 0.25 + rnd() * 0.25;
    b.set({ aSway: 0.6 });
    b.tri([x - 0.01, 0, z], [x + 0.01, 0, z], [x, h, z], "#5c7f3a");
    b.tri([x - 0.01, 0, z], [x, h, z], [x + 0.01, 0, z], "#5c7f3a");
    clump(b, [x, h, z], 0.05, 0.035, 0.05, head, rnd, 0.9);
  }
  return b.geometry();
}

// The wind: vertices sway by their aSway weight, out of step from plant to plant.
export function windMaterial(params, uniforms) {
  const mat = new THREE.MeshLambertMaterial({ vertexColors: true, ...params });
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = uniforms.uTime;
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", `#include <common>
        attribute float aSway;
        uniform float uTime;`)
      .replace("#include <begin_vertex>", `#include <begin_vertex>
        #ifdef USE_INSTANCING
          vec2 spot = instanceMatrix[3].xz;
        #else
          vec2 spot = vec2(0.0);
        #endif
        float phase = dot(spot, vec2(0.13, 0.17));
        float gust = 0.6 + 0.4 * sin(uTime * 0.31 + spot.x * 0.011);
        transformed.x += aSway * gust * (0.12 * sin(uTime * 1.7 + phase) + 0.04 * sin(uTime * 4.1 + phase * 1.7));
        transformed.z += aSway * gust * 0.08 * sin(uTime * 1.3 + phase * 1.3);`);
  };
  mat.customProgramCacheKey = () => `wind-${params.side ?? 0}`;
  return mat;
}
