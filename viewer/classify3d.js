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

// ---------- regions ----------
// Regional colourways and habits, like a model's presets: wall and roof colours, wall finishes, and
// roof choices per building type where a region builds differently (flat-roofed houses in North
// Africa and South Asia, corrugated metal roofs south of the Sahara, mansards in Paris, ...).
// A region is chosen by the country; anything it doesn't set comes from the building type.
//   walls: most building types; house: houses and sheds; roofs: pitched roofs; flat: flat roofs;
//   finish: { type: FINISH }; params: { type: { parameter: schema } }; yellow: yellow centre lines.
const C = (codes) => codes.split(" ");
const FLAT_HOUSE = { roof: { type: "choice", options: { flat: 9, hip: 1 } }, parapet: { type: "range", min: 0.5, max: 1.0 } };
export const REGIONS = {
  northAmerica: { label: "North America", countries: C("US CA PM BM GL"), yellow: true },
  latinAmerica: {
    label: "Latin America and the Caribbean", yellow: true,
    countries: C("MX GT BZ SV HN NI CR PA CU JM HT DO PR BS TT BB AG DM GD KN LC VC CO VE GY SR GF EC PE BO BR PY UY AR CL AW CW"),
    walls: ["#e9d9b8", "#f0e2c8", "#d9a679", "#e8c3a0", "#cfd8c4", "#e6b8a2", "#f2efe6", "#c9d4dc", "#e5cf8f", "#d8b4a0"],
    house: ["#f0e2c8", "#e9c9a0", "#d9e2cc", "#e6b8a2", "#f5f1e6", "#c9d9e6", "#ecd79a", "#e7a98c"],
    roofs: ["#a4553a", "#b4643f", "#8e4a33", "#9a5b45"],
    finish: { house: FINISH.PLAIN, apartment: FINISH.PLAIN, mixed: FINISH.PLAIN, rowhouse: FINISH.PLAIN },
    params: { house: { roof: { type: "choice", options: { flat: 5, gable: 2, hip: 3 } }, pitch: { type: "range", min: 0.3, max: 0.5 }, parapet: { type: "range", min: 0.4, max: 0.9 } } },
  },
  france: {
    label: "France and Belgium (stone and zinc)", countries: C("FR BE LU MC"),
    walls: ["#e6dcc6", "#ddd1b8", "#e9e1cf", "#d5c8ac", "#efe7d6", "#cfc2a6"],
    house: ["#e9e1cf", "#ddd1b8", "#efe7d6", "#d8c9b0", "#c9b89a"],
    roofs: ["#7d858c", "#6e767d", "#8b9298", "#5f666c", "#9b4a33"],
    flat: ["#9aa1a6", "#8c9398", "#a9aeb0"],
    params: {
      apartment: { roof: { type: "choice", options: { mansard: 6, flat: 4 } }, pitch: { type: "range", min: 1.0, max: 1.4 }, balcony: { type: "toggle", p: 0.75 } },
      mixed: { roof: { type: "choice", options: { mansard: 6, flat: 4 } }, pitch: { type: "range", min: 1.0, max: 1.4 }, balcony: { type: "toggle", p: 0.7 } },
      house: { roof: { type: "choice", options: { gable: 5, hip: 4, mansard: 1 } }, pitch: { type: "range", min: 0.6, max: 1.0 } },
    },
    finish: { house: FINISH.PLAIN },
  },
  britain: {
    label: "Britain and Ireland (brick and slate)", countries: C("GB IE IM JE GG"),
    walls: ["#9b5444", "#a65f4a", "#8c4a3c", "#b9735a", "#c79a7a", "#e8e2d6"],
    house: ["#9b5444", "#a65f4a", "#b9735a", "#8c4a3c", "#e8e2d6", "#d9cfbd"],
    roofs: ["#4b4d52", "#5a5d63", "#3f4247", "#6a3f33"],
    finish: { house: FINISH.BRICK },
    params: { house: { roof: { type: "choice", options: { gable: 6, hip: 4 } } } },
  },
  lowlands: {
    label: "Low Countries and Denmark (dark brick)", countries: C("NL DK"),
    walls: ["#7e4a3a", "#8c5443", "#6e4235", "#9b5d48", "#a86b52", "#c9a27a"],
    house: ["#7e4a3a", "#8c5443", "#9b5d48", "#c9a27a", "#e6dcc8"],
    roofs: ["#3f4044", "#5a3a31", "#4b4d52", "#8f3b2c"],
    finish: { house: FINISH.BRICK },
    params: { house: { roof: { type: "choice", options: { gable: 8, hip: 2 } }, pitch: { type: "range", min: 0.8, max: 1.2 } } },
  },
  central: {
    label: "Central Europe (render and red tiles)", countries: C("DE AT CH CZ SK HU PL SI LI"),
    walls: ["#f0e6d2", "#e8d8b8", "#eaeae2", "#dcc9a3", "#e9d3c4", "#d8dfd0", "#f3efe4"],
    house: ["#f0e6d2", "#e8d8b8", "#f3efe4", "#e9d3c4", "#d8dfd0", "#e6dbb0"],
    roofs: ["#a2412f", "#8f3b2c", "#b0503a", "#6d3a30", "#4e4f52"],
    finish: { house: FINISH.PLAIN, apartment: FINISH.PLAIN, rowhouse: FINISH.PLAIN },
    params: { house: { roof: { type: "choice", options: { gable: 7, hip: 3 } }, pitch: { type: "range", min: 0.8, max: 1.1 } } },
  },
  nordic: {
    label: "Nordic countries (painted timber)", countries: C("NO SE FI IS FO AX"),
    walls: ["#e3dccb", "#d9cfb8", "#c9b8a2", "#e9e4da", "#b9735a"],
    house: ["#8e3a2e", "#a8442f", "#e3c46a", "#f1ede2", "#d9cfa8", "#7d8f86", "#c9d6dc"],
    roofs: ["#3f4044", "#5a5d63", "#7a3b30"],
    finish: { house: FINISH.SIDING },
    params: { house: { roof: { type: "choice", options: { gable: 8, hip: 2 } }, pitch: { type: "range", min: 0.7, max: 1.0 } } },
  },
  mediterranean: {
    label: "Mediterranean (stucco and terracotta)", countries: C("ES PT IT GR MT CY HR SM VA AD GI TR AL ME"),
    walls: ["#ecdcbc", "#e8c99a", "#f2e8d5", "#dcb685", "#e4c7a6", "#f5f1e8", "#d9a77b", "#cfb58f"],
    house: ["#f5f1e8", "#ecdcbc", "#e8c99a", "#f2e8d5", "#dcb685", "#e9b88f"],
    roofs: ["#b05a3c", "#a24e34", "#c06a45", "#8f4a34"],
    finish: { house: FINISH.PLAIN, apartment: FINISH.PLAIN, mixed: FINISH.PLAIN, rowhouse: FINISH.PLAIN },
    params: { house: { roof: { type: "choice", options: { hip: 5, gable: 3, flat: 3 } }, pitch: { type: "range", min: 0.3, max: 0.5 }, parapet: { type: "range", min: 0.4, max: 0.8 } } },
  },
  eastern: {
    label: "Eastern Europe and Central Asia (panel blocks, metal roofs)",
    countries: C("RU UA BY RO BG RS MD LT LV EE GE AM AZ KZ UZ KG TJ TM MN MK BA XK"),
    walls: ["#d8d6cf", "#c9c6bd", "#e2ddd2", "#b9b7b0", "#d6cdb9", "#e8e3d8", "#c8bfae"],
    house: ["#e6dcc0", "#d7c8a6", "#c9d3c5", "#e8d0b0", "#b9c9d6", "#9b5444", "#f0e9d8"],
    roofs: ["#5f7d64", "#8f3b2c", "#6b7075", "#4f6b88", "#7a7d80"],
    finish: { apartment: FINISH.PLAIN, house: FINISH.PLAIN },
  },
  mena: {
    label: "North Africa and the Middle East (sand and whitewash, flat roofs)",
    countries: C("MA DZ TN LY EG EH SD SA AE QA KW BH OM YE JO SY IQ IR IL PS LB AF"),
    walls: ["#e3d2b0", "#d9c39c", "#efe4cc", "#cdb791", "#f3eee2", "#d6c3a5"],
    house: ["#e3d2b0", "#efe4cc", "#f3eee2", "#d9c39c", "#e8dcc4"],
    roofs: ["#a4553a", "#8a9096"],
    flat: ["#d8cbb0", "#cfc0a2", "#e2d7c0", "#c9bba0"],
    finish: { house: FINISH.PLAIN, apartment: FINISH.PLAIN, mixed: FINISH.PLAIN, rowhouse: FINISH.PLAIN, civic: FINISH.PLAIN },
    params: { house: FLAT_HOUSE, rowhouse: { roof: { type: "choice", options: { flat: 1 } } } },
  },
  subSaharan: {
    label: "Sub-Saharan Africa (rendered block, corrugated metal roofs)",
    countries: C("ET ER DJ SO SS KE UG TZ RW BI CD CG GA GQ CM CF TD NE NG BJ TG GH CI LR SL GN GW SN GM ML BF MR CV ST AO ZM MW MZ ZW BW NA ZA LS SZ MG MU KM SC RE YT"),
    walls: ["#e9e2d0", "#d9c7a5", "#c9b08a", "#e8d9b8", "#cfdde0", "#e6c8a8", "#d4d0c4", "#b9c9a8", "#f0ece2"],
    house: ["#e9e2d0", "#d9c7a5", "#e8d9b8", "#cfdde0", "#e6c8a8", "#c9d8b0", "#f0ece2", "#d9b8a0", "#b8c9d8"],
    roofs: ["#8a9096", "#7b8188", "#9aa0a5", "#5f7f9c", "#8b4f3a", "#4f7a5c", "#a9adb0", "#9b3a2e"],
    finish: { house: FINISH.PLAIN, apartment: FINISH.PLAIN, mixed: FINISH.PLAIN, rowhouse: FINISH.PLAIN, civic: FINISH.PLAIN },
    params: {
      house: { roof: { type: "choice", options: { hip: 5, gable: 4, shed: 2, flat: 2 } }, pitch: { type: "range", min: 0.2, max: 0.4 }, chimney: { type: "toggle", p: 0 } },
      rowhouse: { roof: { type: "choice", options: { gable: 3, flat: 1 } }, pitch: { type: "range", min: 0.2, max: 0.35 }, chimney: { type: "toggle", p: 0 } },
    },
  },
  southAsia: {
    label: "South Asia (painted concrete, flat roofs)", countries: C("IN PK BD LK NP BT MV"),
    walls: ["#e8dcc0", "#f2c9a0", "#d7e3d0", "#efe3b8", "#e4b9a8", "#c9dbe6", "#f0ece0", "#e2c48f"],
    house: ["#f2c9a0", "#d7e3d0", "#efe3b8", "#e4b9a8", "#c9dbe6", "#f0ece0", "#e9a9b8", "#b9e0d0"],
    roofs: ["#a4553a", "#8a9096"],
    flat: ["#bcb6aa", "#a9a397", "#c7c1b4", "#b3ab9c"],
    finish: { house: FINISH.PLAIN, apartment: FINISH.PLAIN, mixed: FINISH.PLAIN, rowhouse: FINISH.PLAIN },
    params: { house: FLAT_HOUSE, rowhouse: { roof: { type: "choice", options: { flat: 1 } } } },
  },
  eastAsia: {
    label: "East Asia (tiled towers, grey tile roofs)", countries: C("CN JP KR KP TW HK MO"),
    walls: ["#e8e6e0", "#d9d6cf", "#cfd3d4", "#ece4d6", "#bfc3c4", "#e2ddd3"],
    house: ["#ece8df", "#d9d6cf", "#e2ddd3", "#c9b8a2", "#bfc3c4"],
    roofs: ["#4f5359", "#5c6066", "#3f4247", "#6b4a3a"],
    finish: { house: FINISH.PLAIN, apartment: FINISH.PLAIN, tower: FINISH.PLAIN },
    params: { house: { roof: { type: "choice", options: { gable: 4, hip: 4, flat: 2 } }, chimney: { type: "toggle", p: 0 } } },
  },
  southeastAsia: {
    label: "Southeast Asia (pastel render, tile and metal roofs)", countries: C("TH VN LA KH MM MY SG ID PH BN TL"),
    walls: ["#efe6d2", "#f2d6a8", "#dfe9d6", "#f0c9b8", "#cfe0e8", "#f6f2e8", "#e9d38f"],
    house: ["#efe6d2", "#f2d6a8", "#dfe9d6", "#f0c9b8", "#cfe0e8", "#e9d38f"],
    roofs: ["#b5532f", "#c0643c", "#7d8188", "#4f6b88", "#9b3a2e"],
    finish: { house: FINISH.PLAIN, apartment: FINISH.PLAIN, mixed: FINISH.PLAIN, rowhouse: FINISH.PLAIN },
    params: { house: { roof: { type: "choice", options: { hip: 4, gable: 4, flat: 2 } }, chimney: { type: "toggle", p: 0 } } },
  },
  oceania: {
    label: "Australia and the Pacific (brick and steel roofs)", countries: C("AU NZ PG FJ NC PF WS TO VU SB"),
    walls: ["#e8e2d6", "#c99a7a", "#b9735a", "#d8d4c9", "#e9e4da", "#bfb8aa"],
    house: ["#c99a7a", "#b9735a", "#e8e2d6", "#d8d4c9", "#9b6a52", "#e9e4da"],
    roofs: ["#4b4d52", "#6e7275", "#a8aaa8", "#8a5a3c", "#3f5560", "#9b4a33"],
    finish: { house: FINISH.BRICK },
    params: { house: { roof: { type: "choice", options: { hip: 6, gable: 3, flat: 1 } }, chimney: { type: "toggle", p: 0.15 } } },
  },
};
const BY_COUNTRY = new Map(Object.entries(REGIONS).flatMap(([id, r]) => r.countries.map((cc) => [cc, id])));

// The region for a country code, or (without one) a rough guess from the location.
export function regionOf(country, [lon, lat]) {
  const id = BY_COUNTRY.get(country) || (lon < -30 ? (lat > 15 ? "northAmerica" : "latinAmerica")
    : lon < 60 ? (lat > 35 ? "central" : lat > 15 ? "mena" : "subSaharan")
    : lon < 95 ? (lat > 40 ? "eastern" : "southAsia") : lat > 20 ? "eastAsia" : lat > -10 ? "southeastAsia" : "oceania");
  return { id, ...REGIONS[id] };
}

// A building type as built in a region: colours, roof choices and wall finish.
const HOUSE_LIKE = new Set(["house", "shed"]);
const REGION_WALLS = new Set(["apartment", "mixed", "rowhouse", "civic", "retail", "worship"]);
const REGION_ROOFS = new Set(["house", "rowhouse", "worship", "apartment", "mixed", "shed"]);
export function regional(type, region) {
  const T = BUILDING_TYPES[type];
  if (!region) return { walls: T.walls, roofs: T.roofs, flat: null, params: T.params, finish: null };
  return {
    walls: (HOUSE_LIKE.has(type) ? region.house : REGION_WALLS.has(type) ? region.walls : null) || T.walls,
    roofs: (REGION_ROOFS.has(type) && region.roofs) || T.roofs,
    flat: region.flat || null,
    params: { ...T.params, ...region.params?.[type] },
    finish: region.finish?.[type] ?? null,
  };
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
