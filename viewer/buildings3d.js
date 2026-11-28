// Building details in the 3D view: a style per building (house, apartment block, tower) chosen from
// its size, wall and roof colours, pitched roofs on small houses, and windows drawn on the walls by
// the shader (floors and bays from the real height), which costs almost nothing for thousands of
// buildings. The map data has heights but no facades or roof shapes, so these are representative.
import * as THREE from "three";

export const HOUSE = 0, BLOCK = 1, TOWER = 2, ROOF = 3;   // aStyle values (ROOF: a pitched-roof piece)

const WALLS = {
  [HOUSE]: ["#ead9bd", "#d9c3a0", "#c4876a", "#e8e2d6", "#cdbfa9", "#b98f74", "#dccfbd"],
  [BLOCK]: ["#e4dccf", "#d6cbb9", "#c9b8a2", "#bfa58c", "#e6e1d8", "#c7bfb3", "#b88a6c"],
  [TOWER]: ["#a8b4be", "#b9c2c8", "#97a4ae", "#c4c8ca", "#aeb8b0"],
};
const ROOFS = ["#9b4a33", "#82473a", "#5f5852", "#6a6f73", "#8a5a3c"];
const color = new THREE.Color();

const hash = (x, y) => {
  let h = Math.imul(Math.round(x * 10) | 0, 73856093) ^ Math.imul(Math.round(y * 10) | 0, 19349663);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};
export const ringArea = (r) => Math.abs(r.reduce((a, [x1, y1], i) => { const [x2, y2] = r[(i + 1) % r.length]; return a + x1 * y2 - x2 * y1; }, 0)) / 2;

// Add style, colour and base height to a building's extruded geometry (no uv, so every piece can be
// merged), and for a small house return a pitched roof piece too (else null).
// ring: footprint in local metres; base: ground height under it; top: its height above the ground.
// whole: for a building cut into pieces at tile edges, the whole building's area, a seed point so
// every piece gets the same colour, and whether a roof is allowed (only on uncut buildings).
export function detailBuilding(geo, ring, base, top, bottom, whole = {}) {
  geo.deleteAttribute("uv");
  const area = whole.area ?? ringArea(ring), height = top;
  const style = height >= 30 ? TOWER : height <= 11 && area < 220 ? HOUSE : BLOCK;
  const seed = whole.seed || ring[0];
  const r = hash(seed[0], seed[1]);
  const palette = WALLS[style];
  color.set(palette[Math.floor(r * palette.length)]);
  paint(geo, color, base, style);

  // A hip roof for small, simple houses (whole buildings, not raised parts): every edge slopes up to
  // a ridge point over the middle.
  if (style !== HOUSE || bottom > 0 || whole.roof === false || ring.length > 14 || area < 25) return null;
  let cx = 0, cy = 0;
  const pts = ring.slice(0, -1);
  for (const [x, y] of pts) { cx += x; cy += y; }
  cx /= pts.length; cy /= pts.length;
  const rise = Math.min(3.2, 0.32 * Math.sqrt(area));
  const y0 = base + top + 0.02, pos = [];
  // Wind each slope so it faces up, whichever way round the footprint was drawn.
  const ccw = pts.reduce((a, [x1, y1], i) => { const [x2, y2] = pts[(i + 1) % pts.length]; return a + x1 * y2 - x2 * y1; }, 0) > 0;
  for (let i = 0; i < pts.length; i++) {
    let [ax, ay] = pts[i], [bx, by] = pts[(i + 1) % pts.length];
    if (!ccw) [ax, ay, bx, by] = [bx, by, ax, ay];
    pos.push(ax, y0, -ay, bx, y0, -by, cx, y0 + rise, -cy);
  }
  const roof = new THREE.BufferGeometry();
  roof.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  roof.computeVertexNormals();
  paint(roof, color.set(ROOFS[Math.floor(hash(cx, cy) * ROOFS.length)]), base, ROOF);
  return roof;
}

function paint(geo, c, base, style) {
  const n = geo.attributes.position.count;
  const col = new Float32Array(n * 3), b = new Float32Array(n), s = new Float32Array(n);
  for (let i = 0; i < n; i++) { col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b; b[i] = base; s[i] = style; }
  geo.setAttribute("color", new THREE.BufferAttribute(col, 3));
  geo.setAttribute("aBase", new THREE.BufferAttribute(b, 1));
  geo.setAttribute("aStyle", new THREE.BufferAttribute(s, 1));
}

// The material for all buildings: wall colours from the buildings, darker flat roofs, and windows
// by floor and bay on every wall (from the world position, so they line up across a building).
export function buildingMaterial() {
  const mat = new THREE.MeshLambertMaterial({ vertexColors: true });
  mat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", `#include <common>
        attribute float aBase;
        attribute float aStyle;
        varying vec3 vWPos;
        varying vec3 vWNrm;
        varying float vBase;
        varying float vStyle;`)
      .replace("#include <project_vertex>", `#include <project_vertex>
        vWPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
        vWNrm = normalize(mat3(modelMatrix) * objectNormal);
        vBase = aBase;
        vStyle = aStyle;`);
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", `#include <common>
        varying vec3 vWPos;
        varying vec3 vWNrm;
        varying float vBase;
        varying float vStyle;
        float cellHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }`)
      .replace("#include <color_fragment>", `#include <color_fragment>
        if (vStyle < 2.5) {
          if (abs(vWNrm.y) > 0.6) {
            // Flat roof: a darker, greyer tone of the walls.
            diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.42, 0.41, 0.4), 0.55);
          } else {
            // Walls: windows by floor and bay. Houses: a few, apartment blocks: rows, towers: glass.
            float rel = vWPos.y - vBase;
            float along = abs(vWNrm.x) > abs(vWNrm.z) ? vWPos.z : vWPos.x;
            float floorH = vStyle < 0.5 ? 2.9 : 3.1;
            float bay = vStyle < 0.5 ? 3.6 : vStyle < 1.5 ? 3.0 : 1.6;
            vec2 cell = vec2(floor(along / bay), floor(rel / floorH));
            float fy = fract(rel / floorH), fx = fract(along / bay);
            float sill = vStyle > 1.5 ? 0.1 : 0.32, head = vStyle > 1.5 ? 0.92 : 0.78;
            float side = vStyle > 1.5 ? 0.04 : 0.24;
            float win = step(sill, fy) * step(fy, head) * step(side, fx) * step(fx, 1.0 - side) * step(0.9, rel);
            if (vStyle < 0.5) win *= step(0.35, cellHash(cell));   // houses: not every bay has a window
            float shade = cellHash(cell + 7.0);
            vec3 dark = vStyle > 1.5 ? vec3(0.32, 0.4, 0.49) : vec3(0.13, 0.17, 0.22);
            vec3 lit = vStyle > 1.5 ? vec3(0.68, 0.76, 0.84) : vec3(0.55, 0.64, 0.72);
            vec3 glass = mix(dark, lit, shade * shade * (vStyle > 1.5 ? 0.9 : 0.6));
            vec3 wall = diffuseColor.rgb;
            vec3 detailed = mix(wall, glass, win * 0.92);
            // Light frames around each window, and a divider down the middle (not on towers' glass).
            if (vStyle < 1.5) {
              float frame = step(sill - 0.035, fy) * step(fy, head + 0.035) * step(side - 0.025, fx) * step(fx, 1.0 - side + 0.025)
                * step(0.9, rel) * (vStyle < 0.5 ? step(0.35, cellHash(cell)) : 1.0);
              float divider = win * step(abs(fx - 0.5), 0.012);
              detailed = mix(detailed, vec3(0.9, 0.88, 0.84), clamp(frame - win + divider, 0.0, 1.0));
            }
            // Towers: a thin band at each floor slab.
            if (vStyle > 1.5) detailed *= 1.0 - 0.18 * step(fy, 0.05);
            // Far away, where a window is smaller than about a pixel, use the average look of the
            // wall instead, so the pattern doesn't shimmer.
            float cover = (head - sill) * (1.0 - 2.0 * side) * (vStyle < 0.5 ? 0.65 : 1.0) * 0.92;
            vec3 average = mix(wall, mix(dark, lit, 0.3), cover);
            float tiny = clamp(max(fwidth(along / bay) * 2.0, fwidth(rel / floorH) * 2.0) - 0.5, 0.0, 1.0);
            diffuseColor.rgb = mix(detailed, average, tiny);
          }
        }`);
  };
  mat.customProgramCacheKey = () => "buildings-v3";
  return mat;
}
