"""Extract the province -> city -> neighbourhood -> postal code hierarchy
from a Canada OSM extract, with a clickable shape for every level.

Usage:  python -P scripts/extract.py <canada.osm.pbf> <build_dir> <viewer_dir>
        [--refilter]        re-run stage 1 even if the filtered file exists
        [--provinces-only]  quick pass that only writes shapes/provinces.geojson

Shapes:
  canada         union of the provinces
  provinces      OSM boundary=administrative admin_level=4
  cities         the admin area (any level 5-10) named like a city/town/village
                 inside it, plus remaining admin_level=8 municipalities
  neighbourhoods finer admin areas inside a city where they exist, otherwise
                 Voronoi cells around place=suburb/quarter/neighbourhood points
                 (approximate); "Rest of <city>" covers gaps between districts
  postal codes   Voronoi cells around the centre of each postal code's addresses,
                 clipped to its neighbourhood (approximate: Canada Post shapes
                 are not open data)

Output (GeoJSON, in viewer_dir):
  shapes/canada.geojson
  shapes/provinces.geojson
  shapes/cities/<PROV>.geojson
  shapes/neighbourhoods/<PROV>/<city>.geojson
  shapes/postcodes/<PROV>/<city>.geojson
  data/addr/<FSA>.json     {postcode: {prov, city, hood, pts:[[lon,lat,no,street]]}}
"""
import collections
import json
import math
import os
import re
import shutil
import sys
import time
import unicodedata

import numpy as np
import osmium
import shapely
from shapely import wkb
from shapely.geometry import mapping
from shapely.strtree import STRtree

HOOD_TYPES = {"suburb", "quarter", "neighbourhood"}
TOWN_TYPES = {"city": 1, "town": 2, "village": 3}
ADMIN_LEVELS = ("4", "5", "6", "7", "8", "9", "10")
# Prefixes stripped before comparing a boundary name with a place name.
NAME_PREFIX = re.compile(r"^(city|town|village|municipality|district|township|county|ville|municipalite|cite|"
                         r"canton|paroisse|regional municipality|rural municipality)\s+(of|de|du|des|d)?\s*")
PC_RE = re.compile(r"^([A-Z]\d[A-Z])\s*-?\s*(\d[A-Z]\d)$")
WHOLE = "_"  # neighbourhood id used when a city has no neighbourhoods


def log(msg):
    print(time.strftime("%H:%M:%S"), msg, flush=True)


def norm_pc(raw):
    m = PC_RE.match(raw.strip().upper())
    return f"{m.group(1)} {m.group(2)}" if m else None


def slug(s):
    s = re.sub(r"[^a-z0-9]+", "-", s.lower()).strip("-")
    return s or "x"


def natural_key(s):
    m = re.match(r"\d+", s)
    return (int(m.group()) if m else math.inf, s)


def is_admin(obj, levels):
    t = obj.tags
    return t.get("boundary") == "administrative" and t.get("admin_level") in levels


# ---------------------------------------------------------------- stage 1
def wanted(obj):
    t = obj.tags
    if "addr:postcode" in t:
        return True
    if (t.get("place") in HOOD_TYPES or t.get("place") in TOWN_TYPES) and not obj.is_relation():
        return True
    if (obj.is_relation() or obj.is_way()) and is_admin(obj, ADMIN_LEVELS):
        return True
    return False


def stage1(src, small):
    log("stage 1: filtering " + src)
    n = 0
    with osmium.BackReferenceWriter(small, ref_src=src, overwrite=True) as writer:
        fp = osmium.FileProcessor(src).with_filter(
            osmium.filter.KeyFilter("addr:postcode", "place", "boundary"))
        for obj in fp:
            if wanted(obj):
                writer.add(obj)
                n += 1
                if n % 500000 == 0:
                    log(f"  kept {n:,} objects")
    log(f"stage 1 done: kept {n:,} objects -> {small} ({os.path.getsize(small)/1e6:.0f} MB)")


# ---------------------------------------------------------------- stage 2
def way_centroid(way):
    xs, ys = [], []
    for nd in way.nodes:
        if nd.location.valid():
            xs.append(nd.location.lon)
            ys.append(nd.location.lat)
    if not xs:
        return None
    return sum(xs) / len(xs), sum(ys) / len(ys)


def stage2(small):
    log("stage 2: building geometries")
    wkbf = osmium.geom.WKBFactory()
    provinces, cities, hoods, towns = [], [], [], []
    pcs = {}                                   # pc -> [sum_lon, sum_lat, n]
    addrs = collections.defaultdict(list)      # pc -> [(lon, lat, number, street)]

    fp = (osmium.FileProcessor(small)
          .with_locations()
          .with_areas(osmium.filter.TagFilter(("boundary", "administrative"))))
    for obj in fp:
        t = obj.tags
        if obj.is_area():
            level = t.get("admin_level")
            if t.get("boundary") != "administrative" or level not in ADMIN_LEVELS:
                continue
            try:
                geom = wkb.loads(wkbf.create_multipolygon(obj), hex=True)
            except Exception as e:
                log(f"  skip area {t.get('name')}: {e}")
                continue
            rec = {"name": t.get("name:en") or t.get("name") or "",
                   "name_fr": t.get("name:fr") or t.get("name") or "",
                   "pop": parse_pop(t.get("population", "")), "geom": geom}
            if level == "4":
                rec["code"] = (t.get("ISO3166-2") or t.get("ref") or "").replace("CA-", "")
                provinces.append(rec)
            elif rec["name"]:
                rec["level"] = int(level)
                cities.append(rec)  # every admin area 5-10; the real cities are picked later
            continue

        if obj.is_node():
            if not obj.location.valid():
                continue
            lon, lat = obj.location.lon, obj.location.lat
        elif obj.is_way():
            c = way_centroid(obj)
            if c is None:
                continue
            lon, lat = c
        else:
            continue

        if t.get("place") in HOOD_TYPES and t.get("name"):
            hoods.append({"name": t.get("name"), "type": t.get("place"), "lon": lon, "lat": lat})
        if t.get("place") in TOWN_TYPES and t.get("name"):
            towns.append({"names": {t.get(k) for k in ("name", "name:en", "name:fr", "official_name")
                                    if t.get(k)},
                          "type": t.get("place"), "pop": parse_pop(t.get("population", "")),
                          "lon": lon, "lat": lat})

        raw = t.get("addr:postcode")
        pc = norm_pc(raw) if raw else None
        if not pc:
            continue
        rec = pcs.get(pc)
        if rec is None:
            rec = pcs[pc] = [0.0, 0.0, 0]
        rec[0] += lon
        rec[1] += lat
        rec[2] += 1
        addrs[pc].append((round(lon, 6), round(lat, 6),
                          t.get("addr:housenumber", ""), t.get("addr:street", "")))
    log(f"stage 2 done: {len(provinces)} provinces, {len(cities):,} admin areas, {len(towns):,} towns, "
        f"{len(hoods):,} neighbourhood points, {len(pcs):,} postal codes, "
        f"{sum(len(v) for v in addrs.values()):,} addresses")
    return provinces, (cities, towns), hoods, pcs, addrs


def parse_pop(s):
    try:
        return int(float(s.replace(",", "").replace(" ", "")))
    except ValueError:
        return 0


# ---------------------------------------------------------------- geometry helpers
def polygonal(g):
    """Keep only the polygon parts of a geometry (intersections can add lines/points)."""
    g = shapely.make_valid(g)
    if g.geom_type in ("Polygon", "MultiPolygon"):
        return g
    parts = [p for p in shapely.get_parts(g) if p.geom_type in ("Polygon", "MultiPolygon")]
    return shapely.union_all(parts) if parts else shapely.Polygon()


def tile(points, clip):
    """Voronoi cells for points (list of (x, y)) clipped to `clip`; returns cells in input order."""
    if len(points) == 1:
        return [clip]
    pts = np.array(points, dtype=float)
    # Nudge exact duplicates apart so every input gets its own cell.
    seen = collections.Counter()
    for i, (x, y) in enumerate(points):
        k = seen[(x, y)]
        seen[(x, y)] += 1
        if k:
            pts[i] += (k * 1e-6, k * 7e-7)
    vor = shapely.voronoi_polygons(shapely.multipoints(pts), extend_to=clip.envelope.buffer(0.01), ordered=True)
    cells = list(shapely.get_parts(vor))
    if len(cells) != len(points):  # very rare degenerate input: fall back to nearest-point assignment
        tree = STRtree(cells)
        cells = [cells[int(tree.nearest(shapely.Point(p)))] for p in pts]
    return [polygonal(shapely.intersection(c, clip)) for c in cells]


def feature(geom, props, tol):
    g = shapely.simplify(geom, tol, preserve_topology=True) if tol else geom
    g = shapely.set_precision(g, 1e-5)
    if g.is_empty:
        g = shapely.set_precision(geom, 1e-5)
    b = geom.bounds
    props = {**props, "bbox": [round(v, 5) for v in b]}
    return {"type": "Feature", "properties": props, "geometry": mapping(g)}


def dump(path, obj):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(obj, f, ensure_ascii=False, separators=(",", ":"))
    os.replace(tmp, path)


# ---------------------------------------------------------------- provinces
def merge_provinces(provinces):
    by_code = {}
    for p in provinces:
        if not p["code"]:
            continue
        if p["code"] in by_code:
            by_code[p["code"]]["geom"] = by_code[p["code"]]["geom"].union(p["geom"])
        else:
            by_code[p["code"]] = p
    provs = sorted(by_code.values(), key=lambda p: p["code"])
    for p in provs:
        p["geom"] = shapely.make_valid(p["geom"])
        shapely.prepare(p["geom"])
    log("provinces: " + ", ".join(p["code"] for p in provs))
    return provs


def write_provinces(provs, stats, out):
    feats = [feature(p["geom"], {"id": p["code"], "code": p["code"], "name": p["name"],
                                 "name_fr": p["name_fr"], **stats.get(p["code"], {})}, 0.01)
             for p in provs]
    shapes = os.path.join(out, "shapes")
    dump(os.path.join(shapes, "provinces.geojson"), {"type": "FeatureCollection", "features": feats})
    canada = shapely.union_all([shapely.simplify(p["geom"], 0.005, preserve_topology=True) for p in provs])
    dump(os.path.join(shapes, "canada.geojson"), {"type": "FeatureCollection", "features": [
        feature(canada, {"id": "CA", "name": "Canada", "name_fr": "Canada",
                         "provinces": len(provs),
                         "cities": sum(s.get("cities", 0) for s in stats.values()),
                         "postcodes": sum(s.get("postcodes", 0) for s in stats.values())}, 0.01)]})
    return feats


def provinces_only(src, build, out):
    small = os.path.join(build, "provinces.osm.pbf")
    log("provinces-only: collecting admin_level=4 boundaries")
    with osmium.BackReferenceWriter(small, ref_src=src, overwrite=True) as writer:
        fp = osmium.FileProcessor(src, osmium.osm.RELATION).with_filter(
            osmium.filter.TagFilter(("admin_level", "4")))
        for obj in fp:
            if obj.tags.get("boundary") == "administrative":
                writer.add(obj)
    provinces = stage2(small)[0]
    feats = write_provinces(merge_provinces(provinces), {}, out)
    log(f"wrote {len(feats)} provinces to {out}")


# ---------------------------------------------------------------- hierarchy
def norm_name(s):
    s = unicodedata.normalize("NFKD", s or "").encode("ascii", "ignore").decode().lower()
    s = re.sub(r"[-'’.]", " ", s)
    s = re.sub(r"\s+", " ", s).strip()
    return NAME_PREFIX.sub("", s).strip()


def pick_cities(admins, towns):
    """Choose which admin areas are the cities, whatever admin_level the province uses.

    1. An admin area named like a city/town/village point inside it is that place's city
       (Toronto is admin_level 6, Gatineau 8, ...).
    2. A chosen city lying inside a bigger chosen city becomes a district of it.
    3. Remaining admin_level 8 areas outside every city are kept (rural municipalities).
    4. Other admin areas inside a city, at a finer level, are its districts.
    """
    admins = [a for a in admins if not a.update(geom=polygonal(a["geom"])) and not a["geom"].is_empty]
    for a in admins:
        a["norm"] = {norm_name(a["name"]), norm_name(a["name_fr"])}
        a["area"] = a["geom"].area
        a["districts"] = collections.defaultdict(list)
    tree = STRtree([a["geom"] for a in admins])

    order = sorted(range(len(towns)), key=lambda i: (TOWN_TYPES[towns[i]["type"]], -towns[i]["pop"]))
    pts = shapely.points([t["lon"] for t in towns], [t["lat"] for t in towns])
    ti, ai = tree.query(pts, predicate="within")
    cand = collections.defaultdict(list)
    for t, a in zip(ti, ai):
        cand[int(t)].append(int(a))
    chosen = {}
    for t in order:
        names = {norm_name(n) for n in towns[t]["names"]}
        matches = [a for a in cand[t] if admins[a]["norm"] & names and a not in chosen]
        if matches:
            a = min(matches, key=lambda a: (admins[a]["level"], -admins[a]["area"]))
            chosen[a] = towns[t]
            admins[a]["pop"] = admins[a]["pop"] or towns[t]["pop"]
            # "Town of Okotoks" -> "Okotoks"
            admins[a]["name"] = re.sub(r"^(City|Town|Village|Municipality|District|Township|Resort Municipality)"
                                       r" of ", "", admins[a]["name"])

    rp = {i: a["geom"].representative_point() for i, a in enumerate(admins)}
    ids = sorted(chosen, key=lambda i: -admins[i]["area"])
    chosen_tree = STRtree([admins[i]["geom"] for i in ids])
    accepted = set()
    cities = []
    for i in ids:
        around = {ids[int(j)] for j in chosen_tree.query(rp[i], predicate="within")}
        if not any(j in accepted and j != i and admins[j]["area"] > admins[i]["area"] for j in around):
            accepted.add(i)
            cities.append(i)
    matched = len(cities)
    city_tree = STRtree([admins[i]["geom"] for i in cities])
    for i, a in enumerate(admins):
        if a["level"] == 8 and i not in chosen and not len(city_tree.query(rp[i], predicate="within")):
            cities.append(i)
    city_set = set(cities)
    log(f"cities: {matched:,} matched to a place name, {len(cities) - matched:,} other municipalities")

    city_tree = STRtree([admins[i]["geom"] for i in cities])
    for i, a in enumerate(admins):
        if i in city_set:
            continue
        hits = [cities[int(j)] for j in city_tree.query(rp[i], predicate="within")]
        hits = [c for c in hits if admins[c]["level"] < a["level"] or (i in chosen)]
        if hits:
            home = min(hits, key=lambda c: admins[c]["area"])
            if a["area"] < admins[home]["area"] * 0.9:
                admins[home]["districts"][a["level"]].append(a)
    return [admins[i] for i in cities]


def build_outputs(provinces, admins_towns, hoods, pcs, addrs, out):
    provs = merge_provinces(provinces)
    shapes = os.path.join(out, "shapes")
    for sub in ("shapes", "data"):
        shutil.rmtree(os.path.join(out, sub), ignore_errors=True)
    cities = pick_cities(*admins_towns)

    # Cities -> province (by a point inside each city), unique ids per province.
    city_by_prov = collections.defaultdict(list)
    for c in cities:
        rp = c["geom"].representative_point()
        for p in provs:
            if p["geom"].contains(rp):
                city_by_prov[p["code"]].append(c)
                break
    all_cities = []
    for code, cs in city_by_prov.items():
        used = set()
        for c in sorted(cs, key=lambda c: (-c["pop"], c["name"])):
            cid, k = slug(c["name"]), 2
            while cid in used:
                cid, k = f"{slug(c['name'])}-{k}", k + 1
            used.add(cid)
            c.update(id=cid, prov=code, hoods=[], pcs=[])
            all_cities.append(c)
    log(f"cities placed in provinces: {len(all_cities):,}")

    # Smaller cities win where municipal boundaries overlap (e.g. a town inside a county).
    all_cities.sort(key=lambda c: c["geom"].area)
    city_tree = STRtree([c["geom"] for c in all_cities])

    def city_of(xs, ys):
        pts = shapely.points(xs, ys)
        pi, ci = city_tree.query(pts, predicate="within")
        res = [None] * len(xs)
        for i, j in sorted(zip(pi, ci), key=lambda t: (t[0], t[1])):
            if res[i] is None:
                res[i] = all_cities[j]
        return res

    # Neighbourhood points -> city (dedupe same name within a city).
    for h, c in zip(hoods, city_of([h["lon"] for h in hoods], [h["lat"] for h in hoods])):
        if c is not None and h["name"].lower() not in {x["name"].lower() for x in c["hoods"]}:
            c["hoods"].append(h)

    # Postal codes -> city.
    pc_list = sorted(pcs)
    lons = [pcs[k][0] / pcs[k][2] for k in pc_list]
    lats = [pcs[k][1] / pcs[k][2] for k in pc_list]
    dropped = 0
    for pc, lon, lat, c in zip(pc_list, lons, lats, city_of(lons, lats)):
        if c is None:
            dropped += 1
            continue
        c["pcs"].append({"pc": pc, "lon": lon, "lat": lat, "n": pcs[pc][2]})
    log(f"postal codes inside a city: {len(pc_list) - dropped:,}; outside any city: {dropped:,}")

    # Per city: neighbourhood cells, then postal-code cells inside each neighbourhood.
    pc_home = {}
    empty_cells = 0
    stats =collections.defaultdict(lambda: {"cities": 0, "postcodes": 0})
    city_feats = collections.defaultdict(list)
    for n_done, c in enumerate(all_cities, 1):
        geom = c["geom"]
        # Real district boundaries win when they cover most of the city (60%+); among those, the
        # level with the most districts. When they only cover a patch (Ottawa maps a handful of
        # neighbourhoods), they would leave a huge "Rest of" region, so instead the whole city is
        # tiled around its neighbourhood points, with those districts' names added as points.
        levels = [lv for lv, ds in c["districts"].items() if len(ds) >= 2]
        def coverage(ds):
            parts = [polygonal(shapely.intersection(d["geom"], geom)) for d in ds]
            return shapely.union_all(parts).area / geom.area if geom.area else 0
        full = [lv for lv in levels if coverage(c["districts"][lv]) >= 0.6]
        if levels and not full:
            names = {h["name"].lower() for h in c["hoods"]}
            for lv in sorted(levels):
                for d in c["districts"][lv]:
                    if d["name"].lower() in names:
                        continue
                    names.add(d["name"].lower())
                    rp = polygonal(shapely.intersection(d["geom"], geom)).representative_point()
                    if not rp.is_empty:
                        c["hoods"].append({"name": d["name"], "type": "district", "lon": rp.x, "lat": rp.y})
        levels = full
        hood_list = c["hoods"] if len(c["hoods"]) >= 2 else []
        if levels:
            lv = max(levels, key=lambda lv: (len(c["districts"][lv]), lv))
            hood_list, used = [], set()
            for d in sorted(c["districts"][lv], key=lambda d: d["name"]):
                g = polygonal(shapely.intersection(d["geom"], geom))
                if g.is_empty:
                    continue
                hid, k = slug(d["name"]), 2
                while hid in used:
                    hid, k = f"{slug(d['name'])}-{k}", k + 1
                used.add(hid)
                hood_list.append({"id": hid, "name": d["name"], "type": "district", "geom": g, "pcs": []})
            for h in hood_list:
                shapely.prepare(h["geom"])
            gaps = []
            for p in c["pcs"]:
                pt = shapely.Point(p["lon"], p["lat"])
                home = next((h for h in hood_list if h["geom"].contains(pt)), None)
                if home is None:
                    gaps.append(p)
                else:
                    home["pcs"].append(p)
            # Postal codes outside every district get their own region: the rest of the city.
            if gaps:
                rest = polygonal(shapely.difference(geom, shapely.union_all([h["geom"] for h in hood_list])))
                rest = polygonal(shapely.buffer(shapely.buffer(rest, -1e-5), 1e-5))  # drop slivers
                if not rest.is_empty:
                    hood_list.append({"id": "rest", "name": f"Rest of {c['name']}", "type": "rest",
                                      "geom": rest, "pcs": gaps})
                else:
                    for p in gaps:
                        pt = shapely.Point(p["lon"], p["lat"])
                        min(hood_list, key=lambda h: h["geom"].distance(pt))["pcs"].append(p)
        elif hood_list:
            cells = tile([(h["lon"], h["lat"]) for h in hood_list], geom)
            used = set()
            for h, cell in zip(hood_list, cells):
                hid, k = slug(h["name"]), 2
                while hid in used:
                    hid, k = f"{slug(h['name'])}-{k}", k + 1
                used.add(hid)
                h.update(id=hid, geom=cell, pcs=[])
            hood_list = [h for h in hood_list if not h["geom"].is_empty]
            for h in hood_list:
                shapely.prepare(h["geom"])
            for p in c["pcs"]:
                pt = shapely.Point(p["lon"], p["lat"])
                home = next((h for h in hood_list if h["geom"].contains(pt)), None)
                if home is None:  # on a cell edge
                    home = min(hood_list, key=lambda h: h["geom"].distance(pt))
                home["pcs"].append(p)
        else:
            hood_list = [{"id": WHOLE, "name": c["name"], "type": "city", "geom": geom, "pcs": c["pcs"]}]

        hood_feats, pc_feats = [], []
        for h in hood_list:
            if h["pcs"]:
                for p, cell in zip(h["pcs"], tile([(p["lon"], p["lat"]) for p in h["pcs"]], h["geom"])):
                    if cell.is_empty:
                        # Point sits just outside its region (edge/sliver): give it a small square of its own.
                        cell = shapely.box(p["lon"] - 3e-4, p["lat"] - 2e-4, p["lon"] + 3e-4, p["lat"] + 2e-4)
                        empty_cells += 1
                    pc_home[p["pc"]] = (c["prov"], c["id"], h["id"])
                    pc_feats.append(feature(cell, {"id": p["pc"], "name": p["pc"], "hood": h["id"],
                                                   "n": p["n"]}, 0.00002))
            if h["id"] != WHOLE:
                hood_feats.append(feature(h["geom"], {"id": h["id"], "name": h["name"], "type": h["type"],
                                                      "postcodes": len(h["pcs"])}, 0.00005))
        dump(os.path.join(shapes, "neighbourhoods", c["prov"], f"{c['id']}.geojson"),
             {"type": "FeatureCollection", "features": hood_feats})
        dump(os.path.join(shapes, "postcodes", c["prov"], f"{c['id']}.geojson"),
             {"type": "FeatureCollection", "features": pc_feats})
        city_feats[c["prov"]].append(feature(geom, {
            "id": c["id"], "name": c["name"], "pop": c["pop"], "hoods": len(hood_feats),
            "postcodes": len(c["pcs"])}, 0.0005))
        stats[c["prov"]]["cities"] += 1
        stats[c["prov"]]["postcodes"] += len(c["pcs"])
        if n_done % 500 == 0:
            log(f"  tiled {n_done:,} of {len(all_cities):,} cities")

    for code, feats in city_feats.items():
        dump(os.path.join(shapes, "cities", f"{code}.geojson"), {"type": "FeatureCollection", "features": feats})
    write_provinces(provs, stats, out)

    by_fsa = collections.defaultdict(dict)
    for pc, pts in addrs.items():
        if pc in pc_home:
            prov, cid, hid = pc_home[pc]
            pts.sort(key=lambda a: (a[3], natural_key(a[2])))
            by_fsa[pc[:3]][pc] = {"prov": prov, "city": cid, "hood": hid, "pts": pts}
    for fsa, d in by_fsa.items():
        dump(os.path.join(out, "data", "addr", f"{fsa}.json"), d)
    n_hood_cities = sum(1 for c in all_cities if len(c["hoods"]) >= 2)
    log(f"wrote {len(provs)} provinces, {len(all_cities):,} cities ({n_hood_cities:,} with neighbourhoods), "
        f"{len(pc_home):,} postal-code shapes ({empty_cells:,} fallback squares), {len(by_fsa):,} address files")


def main():
    src, build, out = sys.argv[1:4]
    if "--provinces-only" in sys.argv:
        return provinces_only(src, build, out)
    small = os.path.join(build, "canada-filtered-v3.osm.pbf")
    if not os.path.exists(small) or "--refilter" in sys.argv:
        stage1(src, small)
    build_outputs(*stage2(small), out)


if __name__ == "__main__":
    main()
