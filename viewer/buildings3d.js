// Procedural buildings for the 3D view. Every building is classified (classify3d.js: house, row
// houses, apartment block, shops with flats, tower, office, retail, industrial, civic, place of
// worship, shed, part), its parameters resolved from the map data and a seed, and then built by
// parametric parts: walls to the eaves, a roof by type (gable, hip, mansard, mono-pitch, low
// pitch, sawtooth, flat with a parapet), chimneys, rooftop plant and stair cores, set-back tops,
// and church towers with spires. Windows, shopfronts, balconies and wall finishes are drawn on
// the walls by the shader from a table per type, so they cost almost nothing.
import * as THREE from "three";
import { BUILDING_TYPES, TYPE_IDS, classifyBuilding, regional, resolve, seeded, seedOf } from "./classify3d.js";
import { Builder, V, orient, insideRing, distToRing, bestRect, walls, cap, box, signedArea } from "./mesh3d.js";

export const ringArea = (r) => Math.abs(signedArea(r));
const PLAIN = -1;            // aStyle of surfaces without a facade (roofs, plant, chimneys)
const SHOP_H = 4.2;          // shopfront storey (m), the same in the shader
// Flat roofs: light membranes and gravel (the type's roof colours are for pitched roofs).
const FLAT_ROOFS = ["#bdbab3", "#cbc8c1", "#aeaca6", "#d5d2ca", "#a3a6a7", "#b8b2a6"];

export function buildingBuilder() { return new Builder(["aBase", "aStyle", "aFloor", "aSeed"]); }

// spec: { poly (local plan polygon), base (ground height), top, bottom (m above the ground),
//   area (whole building, m²), seed ([x, y]), whole (not cut at a tile edge), landuse, pois, colour,
//   region (regionOf: colourways and habits) }
// Returns the building's type id.
export function generateBuilding(b, spec) {
  const poly = orient(spec.poly);
  const ring = poly[0];
  if (ring.length < 3) return null;
  const rect = bestRect(ring);
  if (!rect) return null;
  const rnd = seeded(seedOf(...spec.seed));
  const height = spec.top - spec.bottom;
  const fill = ringArea(ring) / rect.area;
  const type = classifyBuilding({ height: spec.top, minHeight: spec.bottom, area: spec.area, long: rect.L,
    short: Math.max(1, rect.W), rect: fill, landuse: spec.landuse, pois: spec.pois });
  const T = BUILDING_TYPES[type];
  const R = regional(type, spec.region);
  const p = resolve(R.params, rnd);
  const wall = spec.colour && /^#[0-9a-f]{6}$/i.test(spec.colour) ? soften(spec.colour) : pick(R.walls, rnd);
  const pitchedColor = pick(R.roofs, rnd);
  const style = TYPE_IDS.indexOf(type);
  const z0 = spec.base + spec.bottom + 0.02, z1 = spec.base + spec.top;

  // A pitched roof needs a whole, simple, nearly rectangular footprint; else small houses get a
  // pyramid roof over their own outline, and everything else a flat roof.
  const fits = spec.whole && poly.length === 1 && ring.length <= 16 && fill > 0.8 && rect.W >= 3;
  let roof = type === "worship" ? "gable" : p.roof || "flat";
  if (!fits && roof !== "flat") roof = type === "house" && ring.length <= 14 && insideRing([rect.cx, rect.cy], ring) ? "pyramid" : "flat";
  const roofColor = roof === "flat" || roof === "sawtooth" ? pick(R.flat || FLAT_ROOFS, rnd) : pitchedColor;
  const pitch = p.pitch ?? 0.5;
  const rise = roof === "flat" ? 0 : roof === "sawtooth" ? Math.min(3.5, height * 0.3)
    : Math.min(height * (type === "worship" ? 0.5 : 0.42), rect.W / 2 * pitch, roof === "low" ? 2.5 : 7);
  const eave = z1 - rise;

  // Storeys: the type's storey height fitted to the walls (shops get a taller ground floor).
  const shop = BUILDING_TYPES[type].facade.shop ? SHOP_H : 0;
  const upper = Math.max(0.1, eave - z0 - shop);
  const floor = type === "industrial" && upper < 14 ? upper : upper / Math.max(1, Math.round(upper / T.facade.floor));
  // aSeed packs a random number (0-1), balconies (+2) and a regional wall finish (+4 × (finish + 1)).
  const seed = rnd() + (p.balcony ? 2 : 0) + (R.finish != null ? 4 * (R.finish + 1) : 0);
  b.set({ aBase: z0 + shop, aStyle: style, aFloor: floor, aSeed: seed });

  // Set-back top (towers, offices): the top storeys stand back from the walls.
  let topRing = null;
  if (p.crown && height > 30 && fill > 0.75 && insideRing([rect.cx, rect.cy], ring)) {
    const k = 1 - Math.min(0.3, 5 / Math.max(rect.W, 1));
    topRing = ring.map(([x, y]) => [rect.cx + (x - rect.cx) * k, rect.cy + (y - rect.cy) * k]);
  }
  const crownH = topRing ? Math.max(3.5, Math.round(height * p.crown / floor) * floor) : 0;
  const wallTop = eave - crownH;

  // Walls (with their facade), then the top.
  for (const r of poly) walls(b, r, z0, wallTop, wall);
  if (topRing) {
    b.set({ aStyle: PLAIN });
    cap(b, poly, wallTop, roofColor);
    b.set({ aStyle: style });
    walls(b, topRing, wallTop, eave, wall);
  }
  b.set({ aStyle: PLAIN });
  const roofRing = topRing || ring;

  if (roof === "flat") {
    cap(b, topRing ? [topRing] : poly, eave, roofColor);
    if (p.parapet) parapet(b, roofRing, eave, p.parapet, wall);
    if (p.plant) plant(b, roofRing, eave, p.plant, rect, rnd, ringArea(roofRing));
  } else if (roof === "pyramid") {
    let cx = 0, cy = 0;
    for (const [x, y] of ring) { cx += x; cy += y; }
    cx /= ring.length; cy /= ring.length;
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i], c = ring[(i + 1) % ring.length];
      b.tri(V(a[0], a[1], eave), V(c[0], c[1], eave), V(cx, cy, eave + rise), roofColor, [0, 1, 0]);
    }
  } else {
    cap(b, [ring], eave, shade(wall, 0.5));    // ceiling under the roof
    const o = type === "industrial" || roof === "sawtooth" ? 0.15 : p.overhang ?? 0.35;
    if (roof === "gable" || roof === "low") gable(b, rect, eave, rise, o, roofColor, wall);
    else if (roof === "hip") frustum(b, rect, eave, rise, rect.W / 2, o, roofColor);
    else if (roof === "mansard") frustum(b, rect, eave, rise, Math.min(rect.W / 2 - 0.5, rise * 0.45), 0.2, roofColor);
    else if (roof === "shed") mono(b, rect, eave, rise, o, roofColor, wall);
    else if (roof === "sawtooth") sawtooth(b, rect, eave, rise, roofColor, wall);
    // Chimneys along the ridge (one per house; one per ~6 m of a terrace).
    if (p.chimney && rise > 1) {
      const n = type === "rowhouse" ? Math.max(1, Math.round(rect.L / 6)) : 1;
      for (let i = 0; i < n; i++) {
        const s = n === 1 ? rect.L * (rnd() - 0.5) * 0.5 : -rect.L / 2 + rect.L * (i + 0.5) / n;
        const [x, y] = rect.at(s, rect.W * 0.12);
        box(b, x, y, rect.ux, rect.uy, 0.7, 0.6, eave, eave + rise + 0.9, type === "rowhouse" ? shade(wall, 0.8) : "#8a5a48", "#3e3a37");
      }
    }
  }
  if (type === "worship" && p.tower && fits && rect.L > 12) steeple(b, rect, z0, z1, wall, roofColor, style, seed);
  return type;
}

// ---------- roofs (on the footprint's best-fit rectangle; at(s, t): s along, t across) ----------
// Two slopes meeting at a ridge along the long side; gable walls at the ends.
function gable(b, r, e, rise, o, color, wallColor) {
  const a = r.L / 2, w = r.W / 2, drop = o * rise / w;
  const P = (s, t, h) => { const [x, y] = r.at(s, t); return V(x, y, h); };
  for (const sgn of [-1, 1]) {
    const q = [P(-a - o, sgn * (w + o), e - drop), P(a + o, sgn * (w + o), e - drop), P(a + o, 0, e + rise), P(-a - o, 0, e + rise)];
    b.quad(...q, color, [-r.uy * sgn, 1, -r.ux * sgn]);
    b.quad(...q, shade(color, 0.6), [r.uy * sgn, -1, r.ux * sgn]);   // underside of the eaves
  }
  for (const s of [-a, a]) b.tri(P(s, -w, e), P(s, w, e), P(s, 0, e + rise), wallColor, [r.ux * s, 0, -r.uy * s]);
}
// Four slopes up to a top rectangle `inset` in from the walls (inset = half the width: a hip roof
// with a ridge; less: a mansard with a flat top).
function frustum(b, r, e, rise, inset, o, color) {
  const a = r.L / 2 + o, w = r.W / 2 + o, drop = o * rise / Math.max(0.5, inset);
  const ia = Math.max(0, r.L / 2 - inset), iw = Math.max(0, r.W / 2 - inset);
  const P = (s, t, h) => { const [x, y] = r.at(s, t); return V(x, y, h); };
  const lo = e - drop, hi = e + rise;
  const E = [P(-a, -w, lo), P(a, -w, lo), P(a, w, lo), P(-a, w, lo)];
  const I = [P(-ia, -iw, hi), P(ia, -iw, hi), P(ia, iw, hi), P(-ia, iw, hi)];
  for (let i = 0; i < 4; i++) {
    const j = (i + 1) % 4;
    const mx = (E[i][0] + E[j][0]) / 2 - r.cx, mz = (E[i][2] + E[j][2]) / 2 + r.cy;
    const out = [mx, Math.hypot(mx, mz) * 0.5, mz];
    b.tri(E[i], E[j], I[j], color, out);
    b.tri(E[i], I[j], I[i], color, out);
    b.tri(E[i], E[j], I[j], shade(color, 0.6), out.map((v) => -v));
    b.tri(E[i], I[j], I[i], shade(color, 0.6), out.map((v) => -v));
  }
  if (iw > 0.01 && ia > 0.01) b.quad(I[0], I[1], I[2], I[3], shade(color, 0.92), [0, 1, 0]);
}
// One slope across the short side, with a wall on the high side and triangles at the ends.
function mono(b, r, e, rise, o, color, wallColor) {
  const a = r.L / 2, w = r.W / 2;
  const P = (s, t, h) => { const [x, y] = r.at(s, t); return V(x, y, h); };
  b.quad(P(-a - o, -w - o, e), P(a + o, -w - o, e), P(a + o, w + o, e + rise), P(-a - o, w + o, e + rise), color, [0, 1, 0]);
  b.quad(P(-a, w, e), P(a, w, e), P(a, w, e + rise), P(-a, w, e + rise), wallColor, [-r.uy, 0, -r.ux]);
  for (const s of [-a, a]) b.tri(P(s, -w, e), P(s, w, e), P(s, w, e + rise), wallColor, [r.ux * s, 0, -r.uy * s]);
}
// Factory sawtooth: teeth along the long side, each with a glazed vertical face.
function sawtooth(b, r, e, rise, color, wallColor) {
  const a = r.L / 2, w = r.W / 2, n = Math.max(2, Math.round(r.L / 8)), step = r.L / n;
  const P = (s, t, h) => { const [x, y] = r.at(s, t); return V(x, y, h); };
  for (let i = 0; i < n; i++) {
    const s0 = -a + i * step, s1 = s0 + step;
    b.quad(P(s0, -w, e), P(s0, w, e), P(s0, w, e + rise), P(s0, -w, e + rise), "#6f8794", [-r.ux, 0, r.uy]);
    b.quad(P(s0, -w, e + rise), P(s0, w, e + rise), P(s1, w, e), P(s1, -w, e), color, [0, 1, 0]);
    for (const t of [-w, w]) b.tri(P(s0, t, e), P(s1, t, e), P(s0, t, e + rise), wallColor, [-r.uy * t, 0, -r.ux * t]);
  }
}
// A parapet round a flat roof: the walls carry on up, with an inner face and a coping on top.
function parapet(b, ring, h, ph, color) {
  const th = 0.3, coping = shade(color, 0.9), inner = shade(color, 0.85);
  walls(b, ring, h, h + ph, color);
  for (let i = 0; i < ring.length; i++) {
    const [ax, ay] = ring[i], [bx, by] = ring[(i + 1) % ring.length];
    const l = Math.hypot(bx - ax, by - ay);
    if (l < 0.3) continue;
    const nx = -(by - ay) / l * th, ny = (bx - ax) / l * th;     // inward (ring anticlockwise)
    b.quad(V(bx + nx, by + ny, h), V(ax + nx, ay + ny, h), V(ax + nx, ay + ny, h + ph), V(bx + nx, by + ny, h + ph), inner, [nx, 0, -ny]);
    b.quad(V(ax, ay, h + ph), V(bx, by, h + ph), V(bx + nx, by + ny, h + ph), V(ax + nx, ay + ny, h + ph), coping, [0, 1, 0]);
  }
}
// Rooftop plant: a stair/lift core and air handlers, inside the roof and clear of its edges.
function plant(b, ring, h, amount, r, rnd, area) {
  const n = Math.round(amount * Math.min(8, area / 260));
  const greys = ["#a9acaf", "#c3c4c2", "#8f9397", "#b7b3ab"];
  if (area > 350 && amount > 0.3) {
    const s = Math.min(8, Math.sqrt(area) * 0.22);
    for (let k = 0; k < 6; k++) {
      const [x, y] = r.at((rnd() - 0.5) * r.L * 0.5, (rnd() - 0.5) * r.W * 0.5);
      if (insideRing([x, y], ring) && distToRing([x, y], ring) > s * 0.75 + 1) {
        box(b, x, y, r.ux, r.uy, s, s * 0.8, h, h + 3, "#b9b4aa", "#8e8a83");
        break;
      }
    }
  }
  for (let i = 0, tries = 0; i < n && tries < n * 6; tries++) {
    const w = 1.2 + rnd() * 2.6, d = 1 + rnd() * 1.8, hh = 0.8 + rnd() * 1.4;
    const [x, y] = r.at((rnd() - 0.5) * r.L, (rnd() - 0.5) * r.W);
    if (!insideRing([x, y], ring) || distToRing([x, y], ring) < Math.max(w, d) / 2 + 1.2) continue;
    const g = greys[Math.floor(rnd() * greys.length)];
    box(b, x, y, r.ux, r.uy, w, d, h, h + hh, g, shade(g, 0.85));
    i++;
  }
}
// A tower with a spire at one end of the nave.
function steeple(b, r, z0, z1, wall, roofColor, style, seed) {
  const s = Math.min(r.W * 0.5, 7, r.L * 0.3);
  const [x, y] = r.at(r.L / 2 - s / 2, 0);
  const top = z1 + Math.max(6, (z1 - z0) * 0.7);
  b.set({ aStyle: style, aFloor: 7, aSeed: seed % 1 });
  const ring = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([u, v]) => [x + (r.ux * u - r.uy * v) * s / 2, y + (r.uy * u + r.ux * v) * s / 2]);
  walls(b, ring, z0, top, wall);
  b.set({ aStyle: PLAIN });
  cap(b, [ring], top, shade(wall, 0.9));
  const apex = V(x, y, top + s * 2.4);
  for (let i = 0; i < 4; i++) {
    const a = ring[i], c = ring[(i + 1) % 4];
    b.tri(V(a[0], a[1], top), V(c[0], c[1], top), apex, roofColor, [(a[0] + c[0]) / 2 - x, 0.3, -((a[1] + c[1]) / 2 - y)]);
  }
}

const pick = (list, rnd) => list[Math.floor(rnd() * list.length)];
function shade(hex, k) {
  return `#${new THREE.Color(hex).multiplyScalar(k).getHexString()}`;
}
// Mapped building colours are often saturated: tone them toward a warm grey.
function soften(hex) {
  return `#${new THREE.Color(hex).lerp(new THREE.Color("#cfc8bc"), 0.45).getHexString()}`;
}

// ---------- material: facades drawn by the shader from the type table ----------
const glslTable = (fn) => `vec4[${TYPE_IDS.length}](${TYPE_IDS.map((id) => `vec4(${fn(BUILDING_TYPES[id].facade).map((v) => (+v).toFixed(3)).join(",")})`).join(",")})`;

// How dark it is (0 by day, 1 at night), shared by every building material: some windows and the
// shopfronts light up as it gets dark. Set by the 3D view's sky.
export const NIGHT = { value: 0 };

export function buildingMaterial() {
  const mat = new THREE.MeshLambertMaterial({ vertexColors: true });
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uNight = NIGHT;
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", `#include <common>
        attribute float aBase;
        attribute float aStyle;
        attribute float aFloor;
        attribute float aSeed;
        varying vec3 vWPos;
        varying vec3 vWNrm;
        varying float vBase;
        varying float vStyle;
        varying float vFloor;
        varying float vSeed;`)
      .replace("#include <project_vertex>", `#include <project_vertex>
        vWPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
        vWNrm = normalize(mat3(modelMatrix) * objectNormal);
        vBase = aBase; vStyle = aStyle; vFloor = aFloor; vSeed = aSeed;`);
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", `#include <common>
        varying vec3 vWPos;
        varying vec3 vWNrm;
        varying float vBase;
        varying float vStyle;
        varying float vFloor;
        varying float vSeed;
        uniform float uNight;
        // Per building type: (bay, sill, head, side), (mode, skip, shop, finish), (glass tint, 0, 0, 0).
        const vec4 FA[${TYPE_IDS.length}] = ${glslTable((f) => [f.bay, f.sill, f.head, f.side])};
        const vec4 FB[${TYPE_IDS.length}] = ${glslTable((f) => [f.mode, f.skip || 0, f.shop ? 1 : 0, f.finish || 0])};
        const vec4 FC[${TYPE_IDS.length}] = ${glslTable((f) => [f.glass || 0, 0, 0, 0])};
        float cellHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
        float band(float x, float a, float b) { return step(a, x) * step(x, b); }`)
      .replace("#include <color_fragment>", `#include <color_fragment>
        if (vStyle > -0.5 && abs(vWNrm.y) < 0.6) {
          int c = int(vStyle + 0.5);
          vec4 A = FA[c]; vec4 B = FB[c];
          float bay = A.x, sill = A.y, head = A.z, side = A.w;
          int mode = int(B.x + 0.5);
          float seed = fract(vSeed);
          bool balcony = mod(vSeed, 4.0) > 1.5;
          float packed = floor(vSeed / 4.0);
          float finish = packed > 0.5 ? packed - 1.0 : B.w;     // regional finish, else the type's
          float rel = vWPos.y - vBase;           // height above the shopfronts (or the ground)
          float shopH = B.z > 0.5 ? ${SHOP_H.toFixed(1)} : 0.0;
          float along = abs(vWNrm.x) > abs(vWNrm.z) ? vWPos.z : vWPos.x;
          vec3 wall = diffuseColor.rgb;
          // Wall finish, fading out where it would be finer than a pixel.
          float fine = clamp(1.0 - fwidth(rel) * 6.0, 0.0, 1.0);
          if (finish > 0.5 && finish < 1.5) wall *= 1.0 - 0.07 * step(0.78, fract(rel / 0.3)) * fine;
          else if (finish > 1.5 && finish < 2.5) {
            float course = floor(rel / 0.45);
            wall *= 1.0 + (cellHash(vec2(floor(along / 0.9 + mod(course, 2.0) * 0.5), course)) - 0.5) * 0.1 * fine;
          } else if (finish > 2.5) wall *= 1.0 - 0.09 * step(0.5, fract(along / 0.3)) * clamp(1.0 - fwidth(along) * 5.0, 0.0, 1.0);

          vec3 dark = mix(vec3(0.13, 0.17, 0.22), vec3(0.18, 0.28, 0.31), FC[c].x);
          vec3 lit = mix(vec3(0.55, 0.64, 0.72), vec3(0.6, 0.74, 0.76), FC[c].x);
          vec3 detailed = wall;
          float cover = 0.0;
          float glow = 0.0;      // lit glass at night (up close; an average further away)
          float grid = max(fwidth(along / bay), fwidth(rel / max(vFloor, 0.5)));
          if (rel < 0.0) {
            // Shopfronts: glass between mullions, a sign band above, a plinth below.
            float h = rel + shopH;
            float fx = fract(along / 3.2);
            float glassOn = band(h, 0.35, shopH - 1.1) * band(fx, 0.04, 0.96);
            float sign = band(h, shopH - 1.0, shopH - 0.25);
            vec3 signCol = mix(0.5 + 0.5 * cos(6.2831 * (seed + cellHash(vec2(floor(along / 9.0), 1.0)) * 0.5 + vec3(0.0, 0.33, 0.67))), vec3(0.22), 0.5);
            detailed = mix(wall, mix(dark, lit, 0.25 + 0.35 * cellHash(vec2(floor(along / 3.2), 3.0))), glassOn);
            detailed = mix(detailed, signCol, sign);
            cover = 0.6;
            float bayN = floor(along / 3.2);      // some shops are closed for the night, the rest lit unevenly
            glow = glassOn * step(cellHash(vec2(bayN, 17.0)), 0.55) * (0.3 + 0.35 * cellHash(vec2(bayN, 23.0)));
            grid = fwidth(along / 3.2);
          } else {
            float fy = fract(rel / vFloor), fx = fract(along / bay);
            vec2 cell = vec2(floor(along / bay), floor(rel / vFloor));
            float win = 0.0;
            if (mode == 1) win = band(fx, side, 1.0 - side) * step(sill, fy);     // curtain wall over spandrels
            else if (mode != 3) {
              win = band(fy, sill, head) * band(fx, side, 1.0 - side);
              if (B.y > 0.0) win *= step(B.y, cellHash(cell));
              if (mode == 5) win *= 1.0 - step(head - 0.12, fy) * step(0.12, abs(fx - 0.5));   // arched tops
            }
            if (shopH == 0.0) win *= step(0.9, rel);
            float tone = cellHash(cell + 7.0);
            vec3 glass = mix(dark, lit, tone * tone * (mode == 1 ? 0.9 : 0.45));
            detailed = mix(wall, glass, win * 0.92);
            // At night some rooms have their lights on (more in the evening than late at night).
            float roomOn = step(cellHash(cell + 13.0), mode == 1 ? 0.3 : 0.42);
            glow = win * roomOn * (0.55 + 0.45 * cellHash(cell + 29.0));
            cover = (head - sill) * (1.0 - 2.0 * side) * (1.0 - B.y);
            if (mode == 1) { detailed = mix(wall * 0.72, glass, win); cover = 0.85; }
            if (mode == 3) cover = 0.0;
            // Warehouses: roller doors at loading bays along the ground.
            if (mode == 4) {
              float door = band(rel, 0.0, 4.2) * band(fract(along / 12.0), 0.12, 0.38) * step(0.45, cellHash(vec2(floor(along / 12.0), 9.0)));
              detailed = mix(detailed, vec3(0.5, 0.52, 0.53) * (1.0 - 0.08 * step(0.5, fract(rel / 0.25)) * fine), door);
            }
            // Light frames round punched windows.
            if (mode == 0 || mode == 5) {
              float frame = band(fy, sill - 0.035, head + 0.035) * band(fx, side - 0.03, 1.0 - side + 0.03) * step(0.9, rel + shopH);
              if (B.y > 0.0) frame *= step(B.y, cellHash(cell));
              detailed = mix(detailed, vec3(0.9, 0.88, 0.84), clamp(frame - win, 0.0, 1.0));
            }
            // Balconies: a slab and a railing before every other pair of bays, from the first floor up.
            if (balcony && rel + shopH > vFloor * 0.9) {
              float on = band(fract(along / (bay * 2.0)), 0.06, 0.6);
              detailed = mix(detailed, vec3(0.86, 0.85, 0.82), step(fy, 0.07) * on);
              detailed = mix(detailed, detailed * 0.55 + vec3(0.06), band(fy, 0.07, 0.36) * on);
            }
          }
          vec3 average = mix(wall, mix(dark, lit, 0.3), cover);
          float far = clamp(grid * 2.0 - 0.5, 0.0, 1.0);
          diffuseColor.rgb = mix(detailed, average, far);
          if (uNight > 0.0) {
            float g = mix(glow, cover * (rel < 0.0 ? 0.18 : 0.2), far) * uNight;
            vec3 warm = mix(vec3(1.0, 0.78, 0.45), vec3(0.95, 0.9, 0.78), seed);
            totalEmissiveRadiance += warm * g;
          }
        }`);
  };
  mat.customProgramCacheKey = () => "buildings-v9";
  return mat;
}
