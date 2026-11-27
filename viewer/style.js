// MapLibre style for the OpenMapTiles-schema tiles built by Planetiler.
const C = {
  bg: "#f4f1ea", water: "#a9cfe8", waterLine: "#8dbad8", wood: "#d5e5c8", grass: "#e3edd3",
  park: "#d8ead0", residential: "#ece7dd", industrial: "#e8e2e6", building: "#ddd5ca",
  buildingLine: "#c9bfb2", motorway: "#f2b46d", trunk: "#f7cf8c", primary: "#fde3a7",
  minor: "#ffffff", casing: "#cfc6b8", path: "#b9a98f", rail: "#a39e96", text: "#3d3a35",
  halo: "rgba(255,255,255,0.9)", boundary: "#9b8bb4",
};
const NAME = ["coalesce", ["get", "name:en"], ["get", "name_en"], ["get", "name"]];
const FONT = ["Noto Sans Regular"], BOLD = ["Noto Sans Bold"], ITALIC = ["Noto Sans Italic"];

const roadWidth = (base) => ["interpolate", ["exponential", 1.6], ["zoom"],
  5, base * 0.15, 10, base * 0.6, 14, base * 2, 18, base * 12];
const classIs = (...v) => ["match", ["get", "class"], v, true, false];

// tileJsonUrl: "pmtiles://tiles/canada.pmtiles" (offline) or an online TileJSON URL.
export function buildStyle(tileJsonUrl, attribution = "© OpenStreetMap contributors") {
  const road = (id, filter, color, width, extra = {}) => ({
    id, type: "line", source: "osm", "source-layer": "transportation", filter,
    layout: { "line-cap": "round", "line-join": "round" },
    paint: { "line-color": color, "line-width": width, ...extra },
  });
  const roads = [
    ["motorway", classIs("motorway"), C.motorway, 4, 4],
    ["trunk", classIs("trunk"), C.trunk, 3.4, 5],
    ["primary", classIs("primary"), C.primary, 3, 7],
    ["secondary", classIs("secondary", "tertiary"), C.minor, 2.4, 9],
    ["minor", classIs("minor", "service"), C.minor, 1.6, 12],
  ];
  const casing = roads.map(([n, f, , w, z]) =>
    road(`road-${n}-casing`, ["all", f, ["!=", ["get", "brunnel"], "tunnel"]], C.casing,
      ["interpolate", ["exponential", 1.6], ["zoom"], 5, w * 0.25, 10, w * 0.8, 14, w * 2.6, 18, w * 14],
      { "line-opacity": ["interpolate", ["linear"], ["zoom"], z, 0, z + 1, 1] }));
  const fill = roads.map(([n, f, c, w, z]) =>
    road(`road-${n}`, f, c, roadWidth(w), {
      "line-opacity": ["interpolate", ["linear"], ["zoom"], z, 0, z + 0.5, 1] }));

  return {
    version: 8,
    glyphs: "fonts/{fontstack}/{range}.pbf",
    sources: {
      osm: { type: "vector", url: tileJsonUrl, attribution },
    },
    layers: [
      { id: "background", type: "background", paint: { "background-color": C.bg } },
      { id: "landcover", type: "fill", source: "osm", "source-layer": "landcover",
        paint: { "fill-color": ["match", ["get", "class"], "wood", C.wood, "forest", C.wood,
          ["grass", "farmland", "meadow"], C.grass, "ice", "#f5f8fb", "sand", "#efe6c8",
          "wetland", "#dde8dd", "rock", "#e2ded8", C.grass], "fill-opacity": 0.75 } },
      { id: "landuse", type: "fill", source: "osm", "source-layer": "landuse",
        paint: { "fill-color": ["match", ["get", "class"], "residential", C.residential,
          ["industrial", "commercial", "retail"], C.industrial, ["cemetery", "pitch", "stadium"], C.park,
          C.residential], "fill-opacity": ["interpolate", ["linear"], ["zoom"], 8, 0, 11, 0.8] } },
      { id: "park", type: "fill", source: "osm", "source-layer": "park",
        paint: { "fill-color": C.park, "fill-opacity": 0.7 } },
      { id: "water", type: "fill", source: "osm", "source-layer": "water",
        paint: { "fill-color": C.water } },
      { id: "waterway", type: "line", source: "osm", "source-layer": "waterway",
        paint: { "line-color": C.waterLine,
          "line-width": ["interpolate", ["linear"], ["zoom"], 8, 0.5, 14, 2, 18, 5] } },
      { id: "aeroway", type: "fill", source: "osm", "source-layer": "aeroway",
        filter: ["==", ["geometry-type"], "Polygon"], paint: { "fill-color": "#e4e0e8" } },
      { id: "building", type: "fill", source: "osm", "source-layer": "building", minzoom: 13,
        paint: { "fill-color": C.building, "fill-outline-color": C.buildingLine,
          "fill-opacity": ["interpolate", ["linear"], ["zoom"], 13, 0, 14.5, 1] } },
      road("path", classIs("path", "track"), C.path,
        ["interpolate", ["linear"], ["zoom"], 13, 0.5, 18, 2.5], { "line-dasharray": [2, 1.5],
          "line-opacity": ["interpolate", ["linear"], ["zoom"], 13, 0, 14, 1] }),
      road("rail", classIs("rail", "transit"), C.rail,
        ["interpolate", ["linear"], ["zoom"], 8, 0.5, 16, 2], { "line-dasharray": [3, 2] }),
      ...casing, ...fill,
      { id: "boundary-province", type: "line", source: "osm", "source-layer": "boundary",
        filter: ["all", ["==", ["get", "admin_level"], 4], ["!=", ["get", "maritime"], 1]],
        paint: { "line-color": C.boundary, "line-dasharray": [3, 2],
          "line-width": ["interpolate", ["linear"], ["zoom"], 3, 0.8, 10, 2] } },
      { id: "boundary-country", type: "line", source: "osm", "source-layer": "boundary",
        filter: ["all", ["==", ["get", "admin_level"], 2], ["!=", ["get", "maritime"], 1]],
        paint: { "line-color": C.boundary, "line-width": ["interpolate", ["linear"], ["zoom"], 3, 1.2, 10, 3] } },
      { id: "water-name", type: "symbol", source: "osm", "source-layer": "water_name",
        layout: { "text-field": NAME, "text-font": ITALIC, "text-size": 12 },
        paint: { "text-color": "#4a7ba0", "text-halo-color": C.halo, "text-halo-width": 1 } },
      { id: "road-name", type: "symbol", source: "osm", "source-layer": "transportation_name",
        minzoom: 12, layout: { "symbol-placement": "line", "text-field": NAME, "text-font": FONT,
          "text-size": ["interpolate", ["linear"], ["zoom"], 12, 10, 17, 13] },
        paint: { "text-color": C.text, "text-halo-color": C.halo, "text-halo-width": 1.5 } },
      { id: "housenumber", type: "symbol", source: "osm", "source-layer": "housenumber",
        minzoom: 17, layout: { "text-field": ["get", "housenumber"], "text-font": FONT, "text-size": 10 },
        paint: { "text-color": "#8a7f70", "text-halo-color": C.halo, "text-halo-width": 1 } },
      { id: "poi", type: "symbol", source: "osm", "source-layer": "poi", minzoom: 15,
        filter: ["<=", ["get", "rank"], 20],
        layout: { "text-field": NAME, "text-font": FONT, "text-size": 11, "text-max-width": 8 },
        paint: { "text-color": "#6b6259", "text-halo-color": C.halo, "text-halo-width": 1.2 } },
      { id: "place-minor", type: "symbol", source: "osm", "source-layer": "place",
        filter: classIs("village", "hamlet", "suburb", "neighbourhood", "quarter"),
        layout: { "text-field": NAME, "text-font": FONT, "text-size": 12, "text-max-width": 8 },
        paint: { "text-color": C.text, "text-halo-color": C.halo, "text-halo-width": 1.5 } },
      { id: "place-major", type: "symbol", source: "osm", "source-layer": "place",
        filter: classIs("city", "town"),
        layout: { "text-field": NAME, "text-font": BOLD, "text-max-width": 8,
          "text-size": ["interpolate", ["linear"], ["zoom"], 4, 11, 10, 16] },
        paint: { "text-color": C.text, "text-halo-color": C.halo, "text-halo-width": 1.8 } },
    ],
  };
}
