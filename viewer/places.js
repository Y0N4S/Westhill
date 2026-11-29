// My places: home and work. The user types an address, a street, a neighbourhood or a city:
//   an address (with a house number) or a named place is kept as found;
//   a street gets a real address on it;
//   a neighbourhood, town or city gets a real address picked in it, chosen to be believable:
//     home: a house or a home in a residential building (with a flat number for apartment
//       blocks), never a shop, office, school or other workplace, inside residential land use;
//     work: a real workplace (offices first, then schools, hospitals, public offices, shops,
//       restaurants, factories and warehouses), with its name, more likely toward the city's
//       centre and within a reasonable commute of home.
// Places come from OpenStreetMap: Nominatim finds what was typed (with its outline); round random
// spots in it the map's own tiles give candidates (house numbers in residential land use, named
// workplaces, building heights), and Nominatim confirms each one's real address (number, street,
// postcode, city). Kept on the account (signed in) and in this browser.
import * as maplibregl from "./lib/maplibre-gl.mjs";

const NOMINATIM = "https://nominatim.openstreetmap.org";
function pickWeighted(list, weight) {
  const total = list.reduce((sum, x) => sum + weight(x), 0);
  let r = Math.random() * total;
  return list.find((x) => (r -= weight(x)) < 0) || list[0];
}
const STORE = "my-places";

// ---------- storage ----------
let saveRemote = null;   // set by initPlaces when signed in
export function getMyPlaces(user = null) {
  let local = {};
  try { local = JSON.parse(localStorage.getItem(STORE) || "{}"); } catch { /* none */ }
  return { ...local, ...(user?.user_metadata?.my_places || {}) };
}
// Where the day starts: at work in working hours (Monday to Friday, 9:00 to 17:00, the device's
// local time), at home otherwise; the one that's set if only one is. Returns { role, place,
// greeting } or null.
export function startPlace(places, now = new Date()) {
  const day = now.getDay(), hour = now.getHours() + now.getMinutes() / 60;
  const working = day >= 1 && day <= 5 && hour >= 9 && hour < 17;
  const role = working && places.work ? "work" : places.home ? "home" : places.work ? "work" : null;
  if (!role) return null;
  const place = places[role];
  const part = hour < 5 ? "Good night" : hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";
  const where = place.name ? `${place.name}, ${place.address.split(", ")[0]}` : place.address.split(", ").slice(0, 2).join(", ");
  return { role, place, greeting: `${part}. You're ${role === "home" ? "at home" : "at work"}: ${where}` };
}
function setMyPlaces(places) {
  try { localStorage.setItem(STORE, JSON.stringify(places)); } catch { /* private mode */ }
  saveRemote?.(places);
  dispatchEvent(new CustomEvent("my-places", { detail: places }));
}

// ---------- finding what was typed ----------
async function nominatim(params) {
  const res = await fetch(`${NOMINATIM}/search?${new URLSearchParams({ format: "jsonv2", addressdetails: "1", ...params })}`,
    { headers: { Accept: "application/json" } });
  if (!res.ok) throw new Error(`Nominatim ${res.status}`);
  return res.json();
}
const AREA_TYPES = new Set(["city", "town", "village", "hamlet", "municipality", "suburb", "neighbourhood", "quarter", "city_district",
  "borough", "district", "county", "administrative", "state", "region", "province", "island", "locality"]);

// ---------- address text ----------
// Countries that write the number after the street ("Hauptstraße 12").
// Countries that write the postcode before the city ("75012 Paris", "13629 Berlin").
const POST_FIRST = new Set("fr lu mc de at ch nl be dk se no fi pl cz sk it es pt is ee lt hr si gr tr ro bg rs".split(" "));
const NUMBER_AFTER = new Set("de at ch nl be dk se no fi pl cz sk hu it es pt br ar cl co pe uy ve mx ru ua by hr si rs ba mk gr tr is ee lv lt ro bg il".split(" "));
function formatAddress(tags, fallback = {}) {
  const cc = (tags["addr:country"] || fallback.country_code || "").toLowerCase();
  const no = tags["addr:housenumber"], street = tags["addr:street"] || tags["addr:place"];
  // Where buildings have no numbers (common in much of the world), the street and neighbourhood.
  const line = !no ? [street, fallback.neighbourhood || fallback.suburb || fallback.quarter].filter(Boolean).join(", ")
    : NUMBER_AFTER.has(cc) ? `${street} ${no}` : `${no} ${street}`;
  const unit = tags.unit ? (cc === "gb" || cc === "ie" ? `Flat ${tags.unit}` : `Apt ${tags.unit}`) : "";
  const city = tags["addr:city"] || fallback.city || fallback.town || fallback.village || fallback.municipality || "";
  const post = tags["addr:postcode"] || "";
  // North America and Australia: "Toronto, ON M6M 4P5" (province or state code before the postcode).
  const state = /^(us|ca|au)$/.test(cc) ? (fallback["ISO3166-2-lvl4"] || "").split("-")[1] || "" : "";
  const tail = POST_FIRST.has(cc) ? [post, city].filter(Boolean).join(" ")
    : state ? [city, [state, post].filter(Boolean).join(" ")].filter(Boolean).join(", ")
    : [city, post].filter(Boolean).join(cc === "gb" || cc === "ie" ? ", " : " ");
  return [unit ? `${line}, ${unit}` : line, tail].filter(Boolean).join(", ");
}

// ---------- picking a believable address ----------
const randIn = (a, b) => a + Math.random() * (b - a);
function inRing([x, y], ring) {
  let c = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c;
  }
  return c;
}
function inside(p, geo) {
  if (!geo) return true;
  const polys = geo.type === "Polygon" ? [geo.coordinates] : geo.type === "MultiPolygon" ? geo.coordinates : null;
  if (!polys) return true;
  return polys.some((poly) => inRing(p, poly[0]) && !poly.slice(1).some((h) => inRing(p, h)));
}
const km = ([a, b], [c, d]) => Math.hypot((c - a) * Math.cos(((b + d) / 2) * Math.PI / 180), d - b) * 111.32;

// A spot to look round: home anywhere in the area, work more often near the centre.
function spot(role, area) {
  const [s, n, w, e] = area.bbox, c = area.centre;
  for (let i = 0; i < 80; i++) {
    let p;
    if (role === "work" && Math.random() < 0.6) {
      const sx = (e - w) * 0.12, sy = (n - s) * 0.12;   // round the centre (most jobs are)
      const g = () => (Math.random() + Math.random() + Math.random() - 1.5) / 1.5;
      p = [c[0] + g() * sx * 2, c[1] + g() * sy * 2];
    } else p = [randIn(w, e), randIn(s, n)];
    if (inside(p, area.geo)) return p;
  }
  return c;
}

// ---------- candidates from the map's own tiles, confirmed by Nominatim ----------
// One hidden map, moved from spot to spot, whose loaded tiles list house numbers, land use,
// buildings and points of interest round a spot.
let tileMap = null, tileStyle = null;
async function around([lon, lat]) {
  if (!tileMap) {
    const box = document.createElement("div");
    box.style.cssText = "position:fixed;left:-700px;top:0;width:600px;height:600px;";
    document.body.append(box);
    tileMap = new maplibregl.Map({ container: box, style: tileStyle, center: [lon, lat], zoom: 16.3, interactive: false, attributionControl: false, fadeDuration: 0 });
  } else tileMap.jumpTo({ center: [lon, lat], zoom: 16.3 });
  await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("map tiles took too long")), 20000);
    tileMap.once("idle", () => { clearTimeout(t); resolve(); });
    tileMap.triggerRepaint();
  });
  const q = (layer) => tileMap.querySourceFeatures("osm", { sourceLayer: layer });
  return { numbers: q("housenumber"), landuse: q("landuse"), buildings: q("building"), pois: q("poi").filter((f) => f.geometry.type === "Point") };
}
const ptOf = (f) => (f.geometry.type === "Point" ? f.geometry.coordinates : null);
const polysOf = (g) => (g.type === "Polygon" ? [g.coordinates] : g.type === "MultiPolygon" ? g.coordinates : []);
const inFeature = (p, f) => polysOf(f.geometry).some((poly) => inRing(p, poly[0]) && !poly.slice(1).some((h) => inRing(p, h)));
const m = (a, b) => km(a, b) * 1000;

// Kinds of workplace among points of interest, and how likely each is to be someone's work.
const WORK = { office: 4, town_hall: 3, school: 3, college: 3, hospital: 3, university: 3, police: 3, fire_station: 3, library: 2,
  bank: 2, post: 2, doctors: 2, dentist: 1.5, pharmacy: 1.5, grocery: 1.5, shop: 1.2, clothing_store: 1.2, hardware: 1.2,
  car: 1.2, restaurant: 1, cafe: 1, fast_food: 1, bar: 0.8, hairdresser: 1, laundry: 0.8, bakery: 1, cinema: 1, museum: 1, lodging: 1.5 };
const SHOPPY = new Set(Object.keys(WORK));

// Where no house numbers are mapped: homes in residential buildings (or any small building in
// residential land use), their address being the street and neighbourhood.
function buildingHomes(t, area) {
  const homes = t.landuse.filter((f) => f.properties.class === "residential");
  return t.buildings.map((f) => {
    const ring = polysOf(f.geometry)[0]?.[0];
    if (!ring) return null;
    const c = ring.reduce((a, q) => [a[0] + q[0] / ring.length, a[1] + q[1] / ring.length], [0, 0]);
    return { p: c, no: "", h: Number(f.properties.render_height) || 6 };
  }).filter((c) => c && c.h < 40 && inside(c.p, area.geo) && (!homes.length || homes.some((h) => inFeature(c.p, h))));
}
// A home: a house number inside residential land use, not at a shop or office.
function homeCandidates(t, area) {
  const homes = t.landuse.filter((f) => f.properties.class === "residential");
  const busy = t.pois.filter((f) => SHOPPY.has(f.properties.class)).map(ptOf);
  return t.numbers.map((f) => ({ p: ptOf(f), no: f.properties.housenumber }))
    .filter((c) => c.p && c.no && inside(c.p, area.geo) && homes.some((h) => inFeature(c.p, h)) && !busy.some((b) => m(b, c.p) < 15));
}
// A workplace: a named point of interest of a working kind.
function workCandidates(t, area) {
  return t.pois.filter((f) => WORK[f.properties.class] && f.properties.name && f.properties.subclass !== "diplomatic")
    .map((f) => ({ p: ptOf(f), name: f.properties.name, kind: f.properties.subclass || f.properties.class, weight: WORK[f.properties.class] }))
    .filter((c) => c.p && inside(c.p, area.geo));
}
// The real address at a spot (Nominatim reverse): house number, street, postcode, city.
async function addressAt([lon, lat]) {
  const res = await fetch(`${NOMINATIM}/reverse?format=jsonv2&addressdetails=1&zoom=18&lat=${lat}&lon=${lon}`, { headers: { Accept: "application/json" } });
  if (!res.ok) return null;
  const r = await res.json();
  return r?.address ? r : null;
}
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
// Storeys of the building at a point (from its height), for a flat number in a block of flats.
function storeysAt(p, t) {
  const b = t.buildings.find((f) => inFeature(p, f) || polysOf(f.geometry).some((poly) => poly[0].some((q) => m(q, p) < 8)));
  return b ? Math.round((Number(b.properties.render_height) || 0) / 3) : 0;
}

// A real address for `role` inside an area { bbox: [s, n, w, e], centre, geo, name, address }.
// avoid: the other place (work isn't home, and within a commute of it). street: keep to it.
async function pickIn(role, area, avoid = null, street = null) {
  const big = km([area.bbox[2], area.bbox[0]], [area.bbox[3], area.bbox[1]]);
  for (let attempt = 0; attempt < 7; attempt++) {
    const p = street ? [area.centre[0] + randIn(-0.004, 0.004), area.centre[1] + randIn(-0.003, 0.003)] : spot(role, area);
    let t;
    try { t = await around(p); } catch (err) { console.warn(err.message); continue; }
    // Along a named street, any numbered building on it can be a home (a flat over a shop on a high street).
    let cands = role === "home" ? (street ? t.numbers.map((f) => ({ p: ptOf(f), no: f.properties.housenumber })).filter((c) => c.p && c.no)
      : homeCandidates(t, area)) : workCandidates(t, area);
    const unnumbered = role === "home" && !cands.length && attempt >= 2;   // a place without house numbers
    if (unnumbered) cands = buildingHomes(t, area);
    if (avoid) cands = cands.filter((c) => m(c.p, [avoid.lon, avoid.lat]) > 300 && km(c.p, [avoid.lon, avoid.lat]) < Math.max(25, big * 0.6));
    if (!cands.length) continue;
    // Up to three tries in this spot to get a confirmed address (Nominatim asks for 1 request a second).
    for (let k = 0; k < 3 && cands.length; k++) {
      const c = role === "home" ? cands.splice(Math.floor(Math.random() * cands.length), 1)[0]
        : cands.splice(cands.indexOf(pickWeighted(cands, (x) => x.weight)), 1)[0];
      await pause(1100);
      const r = await addressAt(c.p).catch(() => null);
      const ad = r?.address;
      // A street is needed, except where buildings have neither numbers nor named streets:
      // there the neighbourhood (or suburb) is the address, as people give it.
      if (!ad?.road && !(unnumbered && (ad?.neighbourhood || ad?.suburb || ad?.quarter))) continue;
      if (street && ad.road !== street) continue;
      // A home must come back as a home (a house or address point, a residential building).
      if (role === "home" && !unnumbered && !street && (!ad.house_number || (r.category !== "place" && r.category !== "building"))) continue;
      if (role === "home" && !street && r.category === "building" && /^(commercial|retail|office|industrial|warehouse|school|hospital|church)$/.test(r.type)) continue;
      if (role === "home" && street && /^(office|industrial|warehouse|school|hospital|church)$/.test(r.type)) continue;
      const tags = { "addr:housenumber": ad.house_number || c.no || "", "addr:street": ad.road || "", "addr:postcode": ad.postcode || "",
        "addr:city": ad.city || ad.town || ad.village || ad.municipality || ad.state || area.name || "", "addr:country": ad.country_code || "" };
      if (!tags["addr:housenumber"] && !unnumbered) continue;
      if (role === "home") {
        const storeys = storeysAt(c.p, t);
        const overShop = street && (r.category === "shop" || r.category === "amenity" || /^(commercial|retail)$/.test(r.type));
        if (overShop && storeys < 4) tags.unit = `${2}${String(1 + Math.floor(Math.random() * 4)).padStart(2, "0")}`;   // the flat upstairs
        else if (storeys >= 4) tags.unit = `${2 + Math.floor(Math.random() * Math.max(1, Math.min(storeys, 40) - 1))}${String(1 + Math.floor(Math.random() * 12)).padStart(2, "0")}`;
      }
      return { role, address: formatAddress(tags, ad), name: role === "work" ? c.name : "", kind: role === "work" ? String(c.kind).replace(/_/g, " ") : "",
        lon: c.p[0], lat: c.p[1], city: tags["addr:city"] || area.name, assigned: true, from: area.name };
    }
  }
  throw new Error(`Couldn't find a ${role === "home" ? "home" : "workplace"} address there just now. Try again, or a different area.`);
}

// What the user typed, made into a place for `role` ("home" or "work"). near: [lon, lat] to favour.
export async function resolvePlace(text, role, { near = null, avoid = null } = {}) {
  const params = { q: text, limit: "1", polygon_geojson: "1", polygon_threshold: "0.0005" };
  if (near) params.viewbox = `${near[0] - 2},${near[1] + 2},${near[0] + 2},${near[1] - 2}`;
  const [r] = await nominatim(params);
  if (!r) throw new Error(`Nothing found for "${text}".`);
  const ad = r.address || {};
  const lon = +r.lon, lat = +r.lat;
  const bb = r.boundingbox.map(Number);   // [s, n, w, e]
  const area = { bbox: bb, centre: [lon, lat], geo: r.geojson?.type?.includes("Polygon") ? r.geojson : null, name: r.name || text, address: ad };
  // An address (a house number) or a named building or business: kept as it is.
  if (ad.house_number || (r.category !== "boundary" && r.category !== "place" && r.category !== "highway" && r.name && !AREA_TYPES.has(r.addresstype))) {
    const tags = { "addr:housenumber": ad.house_number || "", "addr:street": ad.road || ad.pedestrian || "", "addr:postcode": ad.postcode || "",
      "addr:city": ad.city || ad.town || ad.village || "", "addr:country": ad.country_code || "" };
    const address = ad.house_number && tags["addr:street"] ? formatAddress(tags, ad) : r.display_name.split(", ").slice(0, 4).join(", ");
    return { role, address, name: ad.house_number ? "" : r.name || "", lon, lat, city: tags["addr:city"], assigned: false, from: text };
  }
  // A street: a real address on it.
  if (r.category === "highway") return pickIn(role, { ...area, geo: null }, avoid, r.name);
  // A neighbourhood, town or city (or larger): a believable address in it.
  return pickIn(role, area, avoid);
}

// Pick again in the same area (another random address there).
export async function repick(place, avoid = null) {
  return resolvePlace(place.from, place.role, { avoid });
}

// ---------- the panel ----------
// go(lon, lat, name): show a place on the map.
export function initPlaces({ user = null, save = null, go = null, near = () => null, style = null }) {
  saveRemote = save;
  tileStyle = style;
  const $ = (id) => document.getElementById(id);
  const panel = $("places");
  if (!panel) return;
  const render = () => {
    const mine = getMyPlaces(user);
    for (const role of ["home", "work"]) {
      const p = mine[role], row = $(`places-${role}`);
      row.querySelector(".now").textContent = p ? `${p.name ? `${p.name} · ` : ""}${p.address}` : "Not set";
      row.querySelector(".how").textContent = p ? (p.assigned ? `Picked at random in ${p.from}${p.kind ? ` (${p.kind})` : ""}` : "As entered") : "";
      row.querySelector(".again").hidden = !p?.assigned;
      row.querySelector(".show").hidden = !p;
      row.querySelector(".clear").hidden = !p;
    }
  };
  const status = (text, error = false) => { $("places-status").textContent = text; $("places-status").classList.toggle("error", error); };
  const busy = (on) => panel.querySelectorAll("button, input").forEach((el) => { el.disabled = on; });
  const set = async (role, fn) => {
    busy(true);
    status(role === "home" ? "Finding a home address…" : "Finding a workplace address…");
    try {
      const mine = getMyPlaces(user);
      const place = await fn(mine[role === "home" ? "work" : "home"] || null);
      setMyPlaces({ ...mine, [role]: place });
      status(place.assigned ? `${role === "home" ? "Home" : "Work"} set to a real address in ${place.from}.` : `${role === "home" ? "Home" : "Work"} set.`);
    } catch (err) {
      status(err.message || "Couldn't find that.", true);
    } finally {
      busy(false);
      render();
    }
  };
  for (const role of ["home", "work"]) {
    const row = $(`places-${role}`), input = row.querySelector("input");
    const submit = () => { const text = input.value.trim(); if (text) set(role, (avoid) => resolvePlace(text, role, { near: near(), avoid })).then(() => { input.value = ""; }); };
    row.querySelector(".set").onclick = submit;
    input.addEventListener("keydown", (e) => { e.stopPropagation(); if (e.key === "Enter") submit(); if (e.key === "Escape") panel.hidden = true; });
    row.querySelector(".again").onclick = () => set(role, (avoid) => repick(getMyPlaces(user)[role], avoid));
    row.querySelector(".show").onclick = () => { const p = getMyPlaces(user)[role]; if (p) { panel.hidden = true; go?.(p.lon, p.lat, p.name || p.address); } };
    row.querySelector(".clear").onclick = () => { const mine = getMyPlaces(user); delete mine[role]; setMyPlaces(mine); render(); status(""); };
  }
  $("places-close").onclick = () => { panel.hidden = true; };
  const open = () => { panel.hidden = false; status(""); render(); };
  $("places-open").onclick = () => (panel.hidden ? open() : (panel.hidden = true));
  addEventListener("open-places", open);
  render();
}
