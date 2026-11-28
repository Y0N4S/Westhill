// Classification of buildings and ways (roads, paths, railways) for the 3D view, and the kit of
// parametric types they map to.
//
// Each type is described like a small parametric asset (inspired by Polyfork's model programs):
// a parameter schema (ranges, weighted choices, toggles) with a short description, colourways,
// and a facade or cross-section that the generators in buildings3d.js and infra3d.js build from.
// A building's or way's parameters are resolved from its map data first (height, footprint,
// land use, shops and amenities inside it, road class, one-way, surface, ...), and what the data
// doesn't say is picked from the schema with a random sequence seeded by the building's position,
// so the same place always looks the same.
//
// The map data has heights, footprints and road classes, not facades, roof shapes or lane counts,
// so the result is representative, not surveyed.

// ---------- parameters ----------
// Schema entries: { type: "range", min, max } | { type: "choice", options: { value: weight } } |
// { type: "toggle", p: probability }.
export function resolve(schema, rnd, given = {}) {
  const out = {};
  for (const [name, s] of Object.entries(schema)) {
    if (given[name] !== undefined) { out[name] = given[name]; continue; }
    if (s.type === "range") out[name] = s.min + rnd() * (s.max - s.min);
    else if (s.type === "toggle") out[name] = rnd() < s.p;
    else if (s.type === "choice") {
      const entries = Object.entries(s.options), total = entries.reduce((a, [, w]) => a + w, 0);
      let r = rnd() * total;
      out[name] = entries.find(([, w]) => (r -= w) < 0)?.[0] ?? entries[0][0];
    }
  }
  return out;
}

// A small seeded random sequence (mulberry32).
export function seeded(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
export const seedOf = (x, y) => (Math.imul(Math.round(x * 4) | 0, 73856093) ^ Math.imul(Math.round(y * 4) | 0, 19349663)) >>> 0;

// ---------- buildings ----------
// Facade modes (drawn by the building shader): punched windows, curtain wall, ribbon windows,
// none, high strip windows (sheds and warehouses), tall arched windows.
export const FACADE = { PUNCHED: 0, CURTAIN: 1, RIBBON: 2, NONE: 3, CLERESTORY: 4, TALL: 5 };
// Wall finishes (shader): plain render, horizontal siding, brick coursing, ribbed metal cladding.
export const FINISH = { PLAIN: 0, SIDING: 1, BRICK: 2, RIBBED: 3 };

// Building types. facade: { mode, floor (target storey height, m), bay (window spacing, m),
// sill, head (window bottom/top as a fraction of a storey), side (wall each side of a window, as a
// fraction of a bay), skip (share of bays without a window), shop (shopfronts on the ground
// floor), balcony, finish, glass: tint 0 dark blue-grey .. 1 green-blue }.
export const BUILDING_TYPES = {
  shed: {
    label: "Shed or garage", describe: "Small single-storey outbuilding: garages, sheds, kiosks.",
    params: { roof: { type: "choice", options: { gable: 3, flat: 2, shed: 2 } }, pitch: { type: "range", min: 0.25, max: 0.45 } },
    facade: { mode: FACADE.NONE, floor: 3, bay: 4, sill: 0, head: 0, side: 0, skip: 0, finish: FINISH.RIBBED },
    walls: ["#b9b3a8", "#8e8a84", "#c9c1b2", "#7f6a58", "#a7a9a6"], roofs: ["#5e5b57", "#6b6f72", "#7b4b3a"],
  },
  house: {
    label: "Detached house", describe: "Low residential building with a pitched roof (gable or hip), chimney.",
    params: {
      roof: { type: "choice", options: { gable: 5, hip: 4, flat: 1 } }, pitch: { type: "range", min: 0.45, max: 0.85 },
      overhang: { type: "range", min: 0.3, max: 0.6 }, chimney: { type: "toggle", p: 0.55 },
    },
    facade: { mode: FACADE.PUNCHED, floor: 2.8, bay: 3.4, sill: 0.3, head: 0.78, side: 0.26, skip: 0.35, finish: FINISH.SIDING },
    walls: ["#ead9bd", "#d9c3a0", "#c4876a", "#e8e2d6", "#cdbfa9", "#b98f74", "#dccfbd", "#a65f4a", "#e9e4da", "#9fb0b8"],
    roofs: ["#9b4a33", "#82473a", "#5f5852", "#6a6f73", "#8a5a3c", "#4b4d52"],
  },
  rowhouse: {
    label: "Row houses", describe: "A terrace of narrow attached houses under one long gable roof.",
    params: { roof: { type: "choice", options: { gable: 6, flat: 2, mansard: 2 } }, pitch: { type: "range", min: 0.4, max: 0.7 }, chimney: { type: "toggle", p: 0.6 } },
    facade: { mode: FACADE.PUNCHED, floor: 2.9, bay: 2.6, sill: 0.3, head: 0.8, side: 0.22, skip: 0.1, finish: FINISH.BRICK },
    walls: ["#a65f4a", "#b9735a", "#c8a27e", "#9b5444", "#d8c6a8", "#8c6a58"], roofs: ["#4b4d52", "#5f5852", "#6a3f33"],
  },
  apartment: {
    label: "Apartment block", describe: "Low- and mid-rise flats: flat roof with a parapet, rooftop plant, balconies.",
    params: { balcony: { type: "toggle", p: 0.55 }, parapet: { type: "range", min: 0.6, max: 1.1 }, plant: { type: "range", min: 0, max: 1 } },
    facade: { mode: FACADE.PUNCHED, floor: 2.9, bay: 3.0, sill: 0.3, head: 0.8, side: 0.22, skip: 0, finish: FINISH.BRICK },
    walls: ["#e4dccf", "#d6cbb9", "#c9b8a2", "#bfa58c", "#e6e1d8", "#c7bfb3", "#b88a6c", "#a8664f"], roofs: ["#6d6b68", "#7a7774", "#5f5e5c"],
  },
  mixed: {
    label: "Shops with flats above", describe: "Main-street building: shopfronts and a sign band on the ground floor, flats above.",
    params: { balcony: { type: "toggle", p: 0.3 }, parapet: { type: "range", min: 0.8, max: 1.4 }, plant: { type: "range", min: 0, max: 0.6 } },
    facade: { mode: FACADE.PUNCHED, floor: 3.0, bay: 3.2, sill: 0.28, head: 0.8, side: 0.24, skip: 0, shop: true, finish: FINISH.BRICK },
    walls: ["#c9a587", "#b9735a", "#d8c6a8", "#e2d8c8", "#a65f4a", "#c4b49c"], roofs: ["#5f5e5c", "#6d6b68"],
  },
  tower: {
    label: "Residential tower", describe: "High-rise flats: concrete frame, balconies, a set-back top and a plant room.",
    params: { balcony: { type: "toggle", p: 0.7 }, crown: { type: "range", min: 0.04, max: 0.1 }, plant: { type: "range", min: 0.5, max: 1 } },
    facade: { mode: FACADE.PUNCHED, floor: 2.9, bay: 2.8, sill: 0.15, head: 0.9, side: 0.12, skip: 0, finish: FINISH.PLAIN, glass: 0.3 },
    walls: ["#d9d5cc", "#c9c4ba", "#b8b5ae", "#e3ded2", "#a9a49a"], roofs: ["#77746f"],
  },
  office: {
    label: "Office building", describe: "Commercial offices: glass curtain wall with spandrel bands, lobby, plant crown.",
    params: { crown: { type: "range", min: 0.03, max: 0.08 }, plant: { type: "range", min: 0.6, max: 1 }, ribbon: { type: "toggle", p: 0.35 } },
    facade: { mode: FACADE.CURTAIN, floor: 3.7, bay: 1.5, sill: 0.12, head: 0.95, side: 0.03, skip: 0, finish: FINISH.PLAIN, glass: 0.7 },
    walls: ["#a8b4be", "#b9c2c8", "#97a4ae", "#c4c8ca", "#8fa3a8", "#aeb8b0"], roofs: ["#6f7377"],
  },
  retail: {
    label: "Shops and retail", describe: "Stores and malls: shopfronts and a sign band, flat roof with parapet and rooftop units.",
    params: { parapet: { type: "range", min: 0.9, max: 1.6 }, plant: { type: "range", min: 0.4, max: 1 } },
    facade: { mode: FACADE.NONE, floor: 4.5, bay: 3.5, sill: 0, head: 0, side: 0.06, skip: 0, shop: true, finish: FINISH.PLAIN },
    walls: ["#d8cfc0", "#c9bfae", "#e0d9cc", "#b8aa95", "#cfc6bb"], roofs: ["#77746f", "#8a8783"],
  },
  industrial: {
    label: "Industrial or warehouse", describe: "Sheds and factories: ribbed metal cladding, high strip windows, low or sawtooth roof.",
    params: { roof: { type: "choice", options: { low: 5, flat: 3, sawtooth: 2 } }, pitch: { type: "range", min: 0.08, max: 0.16 }, plant: { type: "range", min: 0, max: 0.5 } },
    facade: { mode: FACADE.CLERESTORY, floor: 7, bay: 6, sill: 0.62, head: 0.8, side: 0.08, skip: 0.25, finish: FINISH.RIBBED },
    walls: ["#b4b8b9", "#9aa3a7", "#c2bdb2", "#8e9a93", "#a7a097", "#7f8c96"], roofs: ["#7d8184", "#6e7275", "#8b8f90"],
  },
  civic: {
    label: "Civic building", describe: "Schools, hospitals, libraries, town halls: brick with ribbon windows, flat roof.",
    params: { parapet: { type: "range", min: 0.8, max: 1.3 }, plant: { type: "range", min: 0.3, max: 0.8 } },
    facade: { mode: FACADE.RIBBON, floor: 3.8, bay: 3.6, sill: 0.35, head: 0.78, side: 0.06, skip: 0, finish: FINISH.BRICK, glass: 0.4 },
    walls: ["#b9735a", "#c8a27e", "#d8c6a8", "#a65f4a", "#cfc3ae"], roofs: ["#6d6b68"],
  },
  worship: {
    label: "Place of worship", describe: "Church, mosque or temple: steep roof, tall windows, a tower with a spire.",
    params: { pitch: { type: "range", min: 0.8, max: 1.2 }, tower: { type: "toggle", p: 0.8 } },
    facade: { mode: FACADE.TALL, floor: 7, bay: 4, sill: 0.25, head: 0.8, side: 0.36, skip: 0, finish: FINISH.BRICK },
    walls: ["#cfc3ae", "#b9a58a", "#a65f4a", "#e2d8c8"], roofs: ["#5f5852", "#4f6b62", "#6a3f33"],
  },
  part: {
    label: "Building part", describe: "A raised or set-back part of a larger building (overhang, upper tower).",
    params: {},
    facade: { mode: FACADE.PUNCHED, floor: 3.2, bay: 2.8, sill: 0.15, head: 0.88, side: 0.12, skip: 0, finish: FINISH.PLAIN, glass: 0.5 },
    walls: ["#c9c4ba", "#b8b5ae", "#a8b4be"], roofs: ["#77746f"],
  },
};
export const TYPE_IDS = Object.keys(BUILDING_TYPES);

const SHOPS = new Set(["shop", "grocery", "clothing_store", "restaurant", "fast_food", "cafe", "bank", "pharmacy", "bakery",
  "hairdresser", "alcohol_shop", "butcher", "laundry", "ice_cream", "bar", "beer", "dentist", "doctors", "veterinary", "car",
  "bicycle", "music", "art_gallery", "post", "cinema", "pub", "jewelry", "books", "furniture", "hardware", "electronics", "mobile_phone"]);
const CIVIC = new Set(["school", "college", "university", "kindergarten", "hospital", "library", "town_hall", "fire_station",
  "police", "museum", "courthouse", "community_centre", "theatre"]);
const CIVIC_LAND = new Set(["school", "college", "university", "kindergarten", "hospital", "library"]);

// info: { height, minHeight, area (m²), long, short (sides of the footprint's best-fit rectangle,
// m), rect (footprint area / that rectangle), landuse (class at the footprint), pois (classes of
// points of interest inside) }.
export function classifyBuilding({ height, minHeight, area, long, short, rect, landuse, pois }) {
  if (minHeight > 0) return "part";
  const has = (set) => pois.some((c) => set.has(c));
  if (pois.includes("place_of_worship") && height >= 6 && area >= 80) return "worship";
  if ((has(CIVIC) || CIVIC_LAND.has(landuse)) && area >= 200) return "civic";
  if (area < 45 && height <= 5) return "shed";
  if (landuse === "industrial" || ((area > 3000 && height <= 16) && landuse !== "residential")) return "industrial";
  const shops = has(SHOPS);
  if (landuse === "retail" || landuse === "commercial" || pois.includes("office")) {
    if (height >= 20) return "office";
    if (shops || area > 600) return "retail";
  }
  if (height >= 36) return "tower";
  if (shops && height >= 7) return "mixed";
  if (height <= 12 && area < 320 && !(long / short > 2.6 && area > 140)) return "house";
  if (height <= 14 && long / short > 2.4 && area < 1800 && rect > 0.75) return "rowhouse";
  if (shops) return "retail";
  return "apartment";
}

// ---------- ways ----------
// Cross-section of each kind of way: lanes (both directions together; one-way ways get half,
// at least one), lane width, shoulders, sidewalks (each side, m; 0 = none), markings, street
// lights (style and spacing, m), barriers and asphalt colour.
export const WAY_TYPES = {
  motorway:  { label: "Motorway", lanes: 6, lane: 3.7, shoulder: 2.5, sidewalk: 0, edge: true, centre: "barrier", lights: "mast", every: 50, guardrail: true, color: "#4a4d54" },
  trunk:     { label: "Trunk road", lanes: 4, lane: 3.6, shoulder: 1.5, sidewalk: 0, edge: true, centre: "double", lights: "cobra", every: 45, guardrail: true, color: "#4f5259" },
  primary:   { label: "Arterial road", lanes: 4, lane: 3.4, shoulder: 0.5, sidewalk: 2.2, edge: true, centre: "double", lights: "cobra", every: 38, color: "#53565d" },
  secondary: { label: "Secondary road", lanes: 2, lane: 3.5, shoulder: 0.8, sidewalk: 2.0, edge: true, centre: "double", lights: "cobra", every: 36, color: "#585b62" },
  tertiary:  { label: "Collector street", lanes: 2, lane: 3.3, shoulder: 0.6, sidewalk: 1.8, centre: "dashed", lights: "cobra", every: 34, color: "#5e6168" },
  minor:     { label: "Residential street", lanes: 2, lane: 3.0, shoulder: 0.3, sidewalk: 1.5, centre: "none", lights: "post", every: 30, color: "#64676d" },
  service:   { label: "Service road or lane", lanes: 1, lane: 4.0, shoulder: 0, sidewalk: 0, centre: "none", lights: "none", color: "#6c6f74" },
  track:     { label: "Track", lanes: 1, lane: 3.0, shoulder: 0, sidewalk: 0, centre: "none", lights: "none", color: "#9a8a6e", unpaved: true },
  footway:   { label: "Footpath", lanes: 1, lane: 2.0, shoulder: 0, sidewalk: 0, centre: "none", lights: "none", color: "#c9c1b0", path: true },
  pedestrian:{ label: "Pedestrian street", lanes: 1, lane: 6.0, shoulder: 0, sidewalk: 0, centre: "none", lights: "post", every: 22, color: "#cfc6b4", path: true },
  cycleway:  { label: "Cycle path", lanes: 1, lane: 2.4, shoulder: 0, sidewalk: 0, centre: "bike", lights: "none", color: "#8f6f62", path: true },
  steps:     { label: "Steps", lanes: 1, lane: 2.0, shoulder: 0, sidewalk: 0, centre: "steps", lights: "none", color: "#b8b2a6", path: true },
  path:      { label: "Path", lanes: 1, lane: 1.6, shoulder: 0, sidewalk: 0, centre: "none", lights: "none", color: "#cbbd9f", path: true, unpaved: true },
  rail:      { label: "Railway", rail: "ballast", gauge: 1.435, bed: 3.4, lights: "none", color: "#8b8277" },
  light_rail:{ label: "Light rail", rail: "ballast", gauge: 1.435, bed: 3.0, lights: "none", color: "#8f877c" },
  tram:      { label: "Tram line", rail: "street", gauge: 1.435, bed: 2.6, lights: "none", color: "#5e6168" },
};
const UNPAVED = new Set(["unpaved", "gravel", "dirt", "ground", "grass", "sand", "fine_gravel", "compacted", "earth", "mud", "wood"]);

// props: the tile's transportation properties. americas: yellow centre lines (the Americas)
// rather than white. Returns the way type and its resolved cross-section.
export function classifyWay(props, americas = false) {
  const cls = props.class, sub = props.subclass;
  let id = cls;
  if (cls === "path") id = ["footway", "pedestrian", "cycleway", "steps"].includes(sub) ? sub : "path";
  else if (cls === "rail" || cls === "transit") id = sub === "tram" ? "tram" : sub === "light_rail" || sub === "subway" || cls === "transit" ? "light_rail" : "rail";
  const t = WAY_TYPES[id] || WAY_TYPES.minor;
  if (t.rail) return { id, ...t, total: t.bed };
  const oneway = props.oneway === 1 || props.oneway === "1" || props.oneway === true || props.ramp === 1;
  let lanes = t.lanes;
  if (oneway) lanes = Math.max(1, Math.round(lanes / 2));
  if (props.ramp === 1) lanes = 1;
  const carriage = lanes * t.lane + 2 * t.shoulder;
  const unpaved = t.unpaved || UNPAVED.has(props.surface);
  const service = cls === "service" && ["parking_aisle", "driveway"].includes(props.service);
  return {
    id, ...t, oneway, lanes, carriage: service ? 3.2 : carriage, total: (service ? 3.2 : carriage) + 2 * t.sidewalk,
    centre: oneway && t.centre !== "barrier" && t.centre !== "bike" && t.centre !== "steps" ? "none" : t.centre,
    color: unpaved && !t.path ? "#9a8a6e" : unpaved ? "#c4b393" : t.color,
    yellow: americas, unpaved,
  };
}
