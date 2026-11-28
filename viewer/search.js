// Place search: countries, regions, districts, cities and towns anywhere on the map, from the
// index built by scripts/build_search.py (data/search/). Only the file for the first letters of
// what's typed is loaded, so searching costs a few hundred kB at most.
const KINDS = ["Country", "Region", "District", "City or town", "Town (approximate area)"];
const BASE = "data/search";

const norm = (s) => s.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
const words = (s) => norm(s).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
const keyOf = (w, n = 2) => Array.from(w).slice(0, n).map((c) => c.codePointAt(0).toString(16)).join("-");

let split = null;
const shards = new Map();
async function loadJSON(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: ${res.status}`);
  if (!url.endsWith(".gz")) return res.json();
  return new Response(res.body.pipeThrough(new DecompressionStream("gzip"))).json();
}
function shard(key) {
  if (!shards.has(key)) shards.set(key, loadJSON(`${BASE}/${key}.json.gz`).catch(() => ({ c: [], e: [] })));
  return shards.get(key);
}

// The best matches for a query: every word typed must start a word of the name.
export async function searchPlaces(query, limit = 8) {
  const q = words(query);
  if (!q.length || Array.from(q.join("")).length < 2) return [];
  split ??= await loadJSON(`${BASE}/index.json.gz`).then((d) => new Set(d.split)).catch(() => new Set());
  // Look in the file for the longest word typed (the most specific).
  const w = q.reduce((a, b) => (Array.from(b).length > Array.from(a).length ? b : a));
  if (Array.from(w).length < 2) return [];
  const k2 = keyOf(w);
  const data = await shard(split.has(k2) && Array.from(w).length >= 3 ? keyOf(w, 3) : k2);
  const full = norm(query).trim();
  const out = [];
  for (const [name, path, score, ctx, kind, lon, lat, en] of data.e) {
    // Match the name, or its English name (München: Munich).
    const ok = (s) => { const nw = words(s); return q.every((x) => nw.some((y) => y.startsWith(x))); };
    const byName = ok(name);
    if (!byName && !(en && ok(en))) continue;
    const n = norm(byName ? name : en);
    const rank = score + (n === full ? 1.2 : n.startsWith(full) ? 0.8 : 0);   // a little extra for the whole name
    out.push({ name: en && !byName ? `${name} (${en})` : name, path, context: data.c[ctx], kind: KINDS[kind] || "", rank, lon, lat });
  }
  out.sort((a, b) => b.rank - a.rank);
  // The same place can be listed twice (a city that is also its own region): keep the first.
  const seen = new Set();
  return out.filter((r) => !seen.has(r.path) && seen.add(r.path)).slice(0, limit);
}

// Streets, addresses and other places anywhere, from OpenStreetMap's Nominatim (favouring those
// near `near` [lon, lat]): [{ name, context, kind, lon, lat }]. Only on Enter, as Nominatim asks.
export async function searchAddresses(query, near = null, limit = 6) {
  let url = `https://nominatim.openstreetmap.org/search?format=jsonv2&limit=${limit}&q=${encodeURIComponent(query)}`;
  if (near) url += `&viewbox=${near[0] - 1},${near[1] + 1},${near[0] + 1},${near[1] - 1}`;
  const res = await fetch(url, { headers: { Accept: "application/json" } });
  if (!res.ok) return [];
  return (await res.json()).map((r) => {
    const [name, ...rest] = r.display_name.split(", ");
    return { name, context: rest.slice(0, 4).join(", "), kind: (r.type || r.category || "place").replace(/_/g, " "), lon: +r.lon, lat: +r.lat };
  });
}

// The search box: opens from the Search button (or "/"), shows matches as you type, arrows and
// Enter to pick, Esc to close; Enter also looks for streets and addresses anywhere (Enter again on
// the same words picks the first). go(hash): open a place. goPoint(lon, lat, name): go to a
// street or address. near(): where the map is, to favour results near it.
export function initSearch(go, goPoint = null, near = () => null) {
  const $ = (id) => document.getElementById(id);
  const box = $("search"), input = $("search-input"), list = $("search-results");
  let results = [], active = -1, token = 0, timer = null, lastOnline = null;

  const open = () => { box.hidden = false; input.value = ""; render([]); input.focus(); };
  const close = () => { box.hidden = true; input.blur(); };
  const pick = (r) => { if (!r) return; close(); if (r.path) go(r.path); else goPoint?.(r.lon, r.lat, r.name); };
  function render(list_, note = "") {
    results = list_;
    active = list_.length ? 0 : -1;
    list.replaceChildren(...list_.map((r, i) => {
      const li = document.createElement("li");
      li.className = i === active ? "on" : "";
      const name = document.createElement("b");
      name.textContent = r.name;
      const sub = document.createElement("span");
      sub.textContent = [r.kind, r.context !== "Country" ? r.context : ""].filter(Boolean).join(" · ");
      li.append(name, sub);
      li.onpointerdown = (e) => { e.preventDefault(); pick(r); };
      return li;
    }));
    if (!list_.length && note) {
      const li = document.createElement("li");
      li.className = "note";
      li.textContent = note;
      list.append(li);
    }
  }
  const highlight = () => [...list.children].forEach((li, i) => li.classList.toggle("on", i === active));

  input.addEventListener("input", () => {
    clearTimeout(timer);
    const q = input.value;
    timer = setTimeout(async () => {
      const t = ++token;
      if (words(q).join("").length < 2) { render([]); return; }
      render(results, "Searching…");
      const r = await searchPlaces(q).catch(() => []);
      if (t === token) render(r, "No places found.");
    }, 120);
  });
  input.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown" && results.length) { active = (active + 1) % results.length; highlight(); e.preventDefault(); }
    else if (e.key === "ArrowUp" && results.length) { active = (active - 1 + results.length) % results.length; highlight(); e.preventDefault(); }
    else if (e.key === "Enter") {
      clearTimeout(timer);
      const q = input.value.trim();
      if (!goPoint || (lastOnline === q && results.length)) pick(results[active]);
      else {
        lastOnline = q;
        const t = ++token;
        render(results, "Searching streets and addresses…");
        Promise.all([searchPlaces(q, 5).catch(() => []), searchAddresses(q, near()).catch(() => [])]).then(([places, addrs]) => {
          if (t !== token) return;
          const seen = places.filter((p) => p.lon != null);
          const extra = addrs.filter((a) => !seen.some((p) => p.name === a.name && Math.abs(p.lon - a.lon) < 0.05 && Math.abs(p.lat - a.lat) < 0.05));
          render([...places, ...extra], "Nothing found.");
        });
      }
    }
    else if (e.key === "Escape") close();
    e.stopPropagation();   // typing here never moves the map or the walker
  });
  input.addEventListener("blur", () => setTimeout(() => { if (document.activeElement !== input) box.hidden = true; }, 150));
  $("search-open").onclick = () => (box.hidden ? open() : close());
  addEventListener("keydown", (e) => {
    const typing = /^(INPUT|TEXTAREA)$/.test(document.activeElement?.tagName) || document.activeElement?.isContentEditable;
    if (e.key === "/" && !typing && box.hidden) { e.preventDefault(); open(); }
  });
}
