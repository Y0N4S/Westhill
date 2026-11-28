"""Country, region and city shapes for the whole world, from Overture Maps divisions
(OpenStreetMap-derived boundaries), for the map's levels above neighbourhoods.

Usage: python -P scripts/extract_world.py <build_dir> <viewer_dir> [--only CC,CC,...] [--jobs N]
                                          [--release R] [--resimplify]

Writes, under <viewer_dir>/shapes/world/ (every file gzip-compressed, see scripts/pack.py):
  countries.geojson.gz             every country
  <CC>/regions.geojson.gz          a country's regions (states, provinces, ...)
  <CC>/<REGION>.geojson.gz         a region's cities and towns
Canada is left out below country level: the app uses the detailed Canadian shapes instead.

Stages:
  1. Download the needed parts of the Overture release (once per release, into <build_dir>).
  2. Simplify every shape to what the map needs at the zoom it is shown at. Slow (10+ minutes),
     so the result is cached in <build_dir> and reused until --resimplify.
  3. Per country, in parallel (--jobs, default: all cores): place cities in regions and fill
     obviously missing pieces by rule (below), then write the files. --only rebuilds just the
     given countries (seconds), keeping everything else as it is.

Rules for obviously missing pieces (each run prints how often each applied):
  1. Part of a country no region covers becomes a region "Rest of <country>".
  2. A small region mostly not covered by mapped towns (a city that is a region of its own,
     like Addis Ababa or Vienna) is also listed as a city inside itself.
  3. A small country with no mapped city (Monaco, Vatican City) is a city of its own.
  4. A place mapped only as a point gets an approximate area (marked "approx"): in Africa
     cities, towns and villages; elsewhere cities and towns.
  5. A region whose real mapped towns cover less than 30% of it, and that has districts in the
     data (Ethiopia's zones, Kenya's sub-counties, US counties, ...), gets a district level between
     region and towns: <CC>/<REGION>/districts.geojson.gz and <CC>/<REGION>/<DISTRICT>.geojson.gz.
     Parts of the region no district covers become "Rest of <region>".
"""
import argparse
import gzip
import json
import math
import os
import pickle
import re
import shutil
import time
import unicodedata
from collections import defaultdict
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

NOREGION = "_"          # region id for cities of countries without regions
CITY_REGION_KM2 = 5000  # largest region (or country) also treated as a city (rules 2 and 3)
# Rule 4: radius of an approximate place area when its population is unknown (km).
PLACE_RADIUS_KM = {"city": 5, "town": 2, "village": 0.7}
AFRICA = set("DZ AO BJ BW BF BI CV CM CF TD KM CG CD CI DJ EG GQ ER SZ ET GA GM GH GN GW KE LS LR LY MG MW ML "
             "MR MU MA MZ NA NE NG RW ST SN SC SL SO ZA SS SD TZ TG TN UG ZM ZW EH YT RE SH".split())
DETAIL = {"country": 600, "region": 400, "locality": 150, "county": 300}   # outline points across a shape's width
# Rule 5: a region whose real mapped towns cover less than this share of it gets a district level.
DISTRICT_COVER = 0.3
CACHE_VERSION = 1


# ---------- small helpers ----------
def slug(text):
    text = unicodedata.normalize("NFKD", text).encode("ascii", "ignore").decode()
    return re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-") or "x"


def rounded(coords, nd=5):
    """Round coordinates (5 decimals is about 1 m), recursively."""
    if isinstance(coords[0], (int, float)):
        return [round(coords[0], nd), round(coords[1], nd)]
    return [rounded(c, nd) for c in coords]


def polygons_of(g):
    """The polygons in any shapely geometry."""
    if g.is_empty:
        return []
    if g.geom_type == "Polygon":
        return [g]
    return [p for part in getattr(g, "geoms", []) for p in polygons_of(part)]


def geo_coords(g):
    from shapely.geometry import mapping
    return json.loads(json.dumps(mapping(g)["coordinates"]))   # tuples -> lists


def as_geometry(parts, nd=5):
    import shapely
    g = parts[0] if len(parts) == 1 else shapely.MultiPolygon(parts)
    return {"type": g.geom_type, "coordinates": rounded(geo_coords(g), nd)}, [round(v, 5) for v in g.bounds]


def leftover(whole, parts, size, min_area):
    """The pieces of `whole` that none of `parts` cover, ignoring slivers (a piece must survive
    shrinking by `size` and have at least `min_area`). Robust to the geometry library's rare
    overlay failures: retried on a 0.1 m grid, else nothing."""
    import shapely
    from shapely.errors import GEOSException

    def attempt(snap):
        w = shapely.set_precision(whole, 1e-6) if snap else whole
        ps = [shapely.set_precision(p, 1e-6) for p in parts] if snap else parts
        gap = w.difference(shapely.union_all(ps))
        gap = gap.buffer(-size).buffer(size).intersection(gap)
        return [p for p in polygons_of(gap) if p.area >= min_area]
    for snap in (False, True):
        try:
            return attempt(snap)
        except GEOSException:
            continue
    return []


def write(path, features):
    """A FeatureCollection, gzip-compressed (the app unpacks it in the browser)."""
    path = path.with_name(path.name + ".gz")
    path.parent.mkdir(parents=True, exist_ok=True)
    data = json.dumps({"type": "FeatureCollection", "features": features}, separators=(",", ":"), ensure_ascii=False)
    path.write_bytes(gzip.compress(data.encode("utf-8"), 9, mtime=0))


def read(path):
    return json.loads(gzip.decompress(path.with_name(path.name + ".gz").read_bytes()))


def feature(props, s):
    return {"type": "Feature", "properties": {**props, "bbox": s["bbox"]}, "geometry": s["geometry"]}


def km2_of(geom, bbox):
    return geom.area * 111.32 ** 2 * math.cos(math.radians((bbox[1] + bbox[3]) / 2))


def lighter(f):
    """The country file loads on every visit: drop specks of islands and simplify further."""
    import shapely
    from shapely.geometry import shape
    g = shape(f["geometry"])
    w, s, e, n = g.bounds
    size = max(e - w, n - s)
    parts = list(getattr(g, "geoms", [g]))
    big = max(p.area for p in parts)
    parts = [p for p in parts if p.area >= big * 0.0005 or p.area >= (size / 300) ** 2]
    g = shapely.make_valid(shapely.MultiPolygon(parts).simplify(size / 250, preserve_topology=True))
    geometry, _ = as_geometry(polygons_of(g), 4)
    return {**f, "geometry": geometry}


# ---------- stages 1 and 2: download, simplify (cached) ----------
def load_shapes(build, release, resimplify):
    cache = build / f"world-shapes-{release}.v{CACHE_VERSION}.pickle"
    if cache.exists() and not resimplify:
        t = time.time()
        with open(cache, "rb") as fh:
            data = pickle.load(fh)
        print(f"simplified shapes loaded from cache in {time.time() - t:.0f}s", flush=True)
        return data

    import duckdb
    src = f"s3://overturemaps-us-west-2/release/{release}/theme=divisions/type=division_area/*"
    points = f"s3://overturemaps-us-west-2/release/{release}/theme=divisions/type=division/*"
    local = build / f"overture-divisions-{release}.parquet"
    places = build / f"overture-places-{release}.parquet"
    con = duckdb.connect()
    for ext in ("httpfs", "spatial"):
        con.install_extension(ext)
        con.load_extension(ext)
    con.sql("SET s3_region='us-west-2'")

    # Stage 1: download only the land areas of countries, regions and cities, and the places
    # mapped only as points (for rule 4).
    if not local.exists():
        t = time.time()
        tmp = local.with_suffix(".tmp")
        con.sql(f"""COPY (
            SELECT id, country, region, subtype, admin_level,
                   names."primary" AS name, names.common AS common, geometry
            FROM read_parquet('{src}', hive_partitioning = false)
            WHERE class = 'land' AND subtype IN ('country', 'region', 'locality')
        ) TO '{tmp.as_posix()}' (FORMAT parquet)""")
        tmp.rename(local)
        print(f"downloaded {local.name} in {time.time() - t:.0f}s", flush=True)
    if not places.exists():
        t = time.time()
        tmp = places.with_suffix(".tmp")
        con.sql(f"""COPY (
            SELECT id, country, region, class, population, names."primary" AS name, names.common AS common,
                   ST_X(geometry) AS lon, ST_Y(geometry) AS lat
            FROM read_parquet('{points}', hive_partitioning = false)
            WHERE subtype = 'locality' AND class IN ('city', 'town', 'village') AND names."primary" IS NOT NULL
        ) TO '{tmp.as_posix()}' (FORMAT parquet)""")
        tmp.rename(places)
        print(f"downloaded {places.name} in {time.time() - t:.0f}s", flush=True)

    # Stage 2: simplify each shape relative to its own size.
    t = time.time()
    con.sql("SET threads = %d" % (os.cpu_count() or 4))

    def shapes(subtype):
        rows = con.sql(f"""
            SELECT id, country, region, admin_level, name, common,
                   ST_AsGeoJSON(ST_MakeValid(ST_SimplifyPreserveTopology(geometry,
                       greatest(ST_XMax(geometry) - ST_XMin(geometry), ST_YMax(geometry) - ST_YMin(geometry)) / {DETAIL[subtype]}))) AS g,
                   ST_XMin(geometry), ST_YMin(geometry), ST_XMax(geometry), ST_YMax(geometry)
            FROM read_parquet('{local.as_posix()}') WHERE subtype = '{subtype}'
        """).fetchall()
        for oid, cc, reg, level, name, common, g, *bbox in rows:
            geom = json.loads(g) if g else None
            if geom and geom["type"] == "GeometryCollection":   # keep the polygon parts
                polys = [p for p in geom["geometries"] if p["type"] in ("Polygon", "MultiPolygon")]
                coords = [c for p in polys for c in ([p["coordinates"]] if p["type"] == "Polygon" else p["coordinates"])]
                geom = {"type": "MultiPolygon", "coordinates": coords} if coords else None
            if not geom or geom["type"] not in ("Polygon", "MultiPolygon") or not cc:
                continue
            en = (common or {}).get("en") if isinstance(common, dict) else None
            yield {"oid": oid, "cc": cc, "region": reg, "level": level, "name": en or name or "?",
                   "geometry": {"type": geom["type"], "coordinates": rounded(geom["coordinates"])},
                   "bbox": [round(b, 5) for b in bbox]}

    data = {"countries": list(shapes("country")), "regions": defaultdict(list),
            "localities": defaultdict(list), "points": defaultdict(list)}
    for s in shapes("region"):
        if s["region"]:
            data["regions"][s["cc"]].append(s)
    for s in shapes("locality"):
        data["localities"][s["cc"]].append(s)
    for cc, cls, pop, name, common, lon, lat in con.sql(
            f"SELECT country, class, population, name, common, lon, lat FROM read_parquet('{places.as_posix()}')").fetchall():
        if cc and (cls != "village" or cc in AFRICA):
            en = common.get("en") if isinstance(common, dict) else None
            data["points"][cc].append((round(lon, 5), round(lat, 5), cls, pop, en or name))
    data = {k: dict(v) if isinstance(v, defaultdict) else v for k, v in data.items()}
    with open(cache.with_suffix(".tmp"), "wb") as fh:
        pickle.dump(data, fh, protocol=pickle.HIGHEST_PROTOCOL)
    cache.with_suffix(".tmp").replace(cache)
    print(f"shapes simplified in {time.time() - t:.0f}s (cached for next time)", flush=True)
    return data


def load_districts(build, release, resimplify):
    """Districts (Overture "county" areas), simplified, per country; cached like the other shapes."""
    cache = build / f"world-districts-{release}.v{CACHE_VERSION}.pickle"
    if cache.exists() and not resimplify:
        with open(cache, "rb") as fh:
            return pickle.load(fh)
    import duckdb
    src = f"s3://overturemaps-us-west-2/release/{release}/theme=divisions/type=division_area/*"
    local = build / f"overture-districts-{release}.parquet"
    con = duckdb.connect()
    for ext in ("httpfs", "spatial"):
        con.install_extension(ext)
        con.load_extension(ext)
    con.sql("SET s3_region='us-west-2'")
    if not local.exists():
        t = time.time()
        con.sql(f"""COPY (
            SELECT id, country, region, names."primary" AS name, names.common AS common, geometry
            FROM read_parquet('{src}', hive_partitioning = false)
            WHERE class = 'land' AND subtype = 'county'
        ) TO '{local.with_suffix(".tmp").as_posix()}' (FORMAT parquet)""")
        local.with_suffix(".tmp").rename(local)
        print(f"downloaded {local.name} in {time.time() - t:.0f}s", flush=True)
    t = time.time()
    out = defaultdict(list)
    for oid, cc, name, common, g, *bbox in con.sql(f"""
            SELECT id, country, name, common,
                   ST_AsGeoJSON(ST_MakeValid(ST_SimplifyPreserveTopology(geometry,
                       greatest(ST_XMax(geometry) - ST_XMin(geometry), ST_YMax(geometry) - ST_YMin(geometry)) / {DETAIL["county"]}))),
                   ST_XMin(geometry), ST_YMin(geometry), ST_XMax(geometry), ST_YMax(geometry)
            FROM read_parquet('{local.as_posix()}')""").fetchall():
        geom = json.loads(g) if g else None
        if not cc or not geom or geom["type"] not in ("Polygon", "MultiPolygon"):
            continue
        en = (common or {}).get("en") if isinstance(common, dict) else None
        out[cc].append({"name": en or name or "?", "geometry": {"type": geom["type"], "coordinates": rounded(geom["coordinates"])},
                        "bbox": [round(b, 5) for b in bbox]})
    out = dict(out)
    with open(cache.with_suffix(".tmp"), "wb") as fh:
        pickle.dump(out, fh, protocol=pickle.HIGHEST_PROTOCOL)
    cache.with_suffix(".tmp").replace(cache)
    print(f"districts simplified in {time.time() - t:.0f}s (cached)", flush=True)
    return out


def write_places(path, items):
    """A list of cities/towns (or districts) with unique ids from their names; returns how many."""
    taken, feats = set(), []
    for c in sorted(items, key=lambda c: c["name"]):
        # A repeated name gets -2, -3, ... (skipping any id already used, e.g. by a place actually
        # called "<name> 2").
        base, k = slug(c["name"]), 1
        cid = base
        while cid in taken:
            k += 1
            cid = f"{base}-{k}"
        taken.add(cid)
        props = {"id": cid, "name": c["name"], **c.get("props", {"level": c.get("level")})}
        if c.get("approx"):
            props["approx"] = True
        feats.append(feature(props, c))
    if feats:
        write(path, feats)
    return feats


# ---------- stage 3: one country ----------
def build_country(task):
    """Place a country's cities in its regions, apply the rules, write its files.
    Returns (country feature, {rule: count}, number of cities). If the district level (rule 5)
    fails for a country, it is built again without districts, and that is reported."""
    try:
        return _build_country(task)
    except Exception as err:   # noqa: BLE001 - one country must not stop the world
        country, regs, localities, points, districts, out = task
        cf, stats, n = _build_country((country, regs, localities, points, [], out))
        stats[f"built without districts ({country['cc']}: {type(err).__name__})"] = 1
        return cf, stats, n


def _build_country(task):
    import shapely
    import shapely.affinity
    from shapely.geometry import shape as to_shape

    country, regs, localities, points, districts, out = task
    cc, stats = country["cc"], defaultdict(int)
    shutil.rmtree(out / cc, ignore_errors=True)
    regs = list(regs)
    valid = lambda s: shapely.make_valid(to_shape(s["geometry"]))
    land = valid(country)

    # Rule 1: part of the country covered by none of its regions (e.g. regions created recently
    # and not yet in the data) becomes a region "Rest of <country>". Border slivers from
    # simplification are ignored: a piece must survive shrinking by 1/300 of the country's size
    # and be at least 0.5% of its area.
    if len(regs) >= 2:
        d = max(country["bbox"][2] - country["bbox"][0], country["bbox"][3] - country["bbox"][1]) / 300
        pieces = sorted(leftover(land, [valid(r) for r in regs], d, land.area * 0.005), key=lambda p: -p.area)
        for i, p in enumerate(pieces, 1):
            parts = polygons_of(shapely.make_valid(p.simplify(d / 2, preserve_topology=True)))
            if parts:
                geometry, bbox = as_geometry(parts)
                regs.append({"oid": None, "cc": cc, "region": f"{cc}-REST{i}", "level": None, "geometry": geometry,
                             "bbox": bbox, "name": f"Rest of {country['name']}" + (f" ({i})" if len(pieces) > 1 else "")})
                stats["rule 1"] += 1

    # Each city goes to the region it lies in (by location: region codes on cities can be out of
    # date, e.g. after a country redraws its regions), else the nearest region.
    geoms = [valid(r) for r in regs]
    tree = shapely.STRtree(geoms) if geoms else None

    def region_of(pt):
        if tree is None:
            return NOREGION
        hit = next((i for i in tree.query(pt) if geoms[i].covers(pt)), None)
        return regs[int(tree.nearest(pt) if hit is None else hit)]["region"]

    cities = defaultdict(list)
    for s in localities:
        w, so, e, n = s["bbox"]
        cities[region_of(shapely.Point((w + e) / 2, (so + n) / 2))].append(s)

    # Rule 2: a city that is a region of its own (Addis Ababa, Vienna, ...) exists in the data
    # only as the region: a small region whose mapped towns cover less than half of it is also
    # listed as a city inside itself.
    for geom, r in zip(geoms, regs):
        if not geom.area or r["oid"] is None or km2_of(geom, r["bbox"]) > CITY_REGION_KM2:
            continue
        towns = [valid(c) for c in cities.get(r["region"], [])]
        if (shapely.union_all(towns).intersection(geom).area / geom.area if towns else 0) < 0.5:
            cities[r["region"]].append({**r, "whole_region": True})
            stats["rule 2"] += 1

    # Rule 4: a place mapped only as a point (common across Africa, where most towns and villages
    # have no mapped boundary) gets an approximate area: the land nearer to it than to any other
    # such place, no further than a radius from its population (or its kind when unknown), never
    # over a mapped town, inside its region.
    mapped = [valid(c) for items in cities.values() for c in items if not c.get("whole_region")]
    mtree = shapely.STRtree(mapped) if mapped else None
    groups, seen = defaultdict(list), set()
    for p in points:
        pt = shapely.Point(p[0], p[1])
        if (p[0], p[1]) in seen or (mtree is not None and any(mapped[i].covers(pt) for i in mtree.query(pt))):
            continue   # already a mapped town (or the same point twice)
        seen.add((p[0], p[1]))
        groups[region_of(pt)].append(p)
    for reg, items in groups.items():
        area = geoms[[r["region"] for r in regs].index(reg)] if tree is not None else land
        if area.is_empty:
            continue
        near_mapped = shapely.union_all([mapped[i] for i in mtree.query(area)]) if mtree is not None else None
        cells = (list(shapely.voronoi_polygons(shapely.MultiPoint([(p[0], p[1]) for p in items]),
                                               extend_to=area.envelope, ordered=True).geoms)
                 if len(items) > 1 else [area.envelope])
        for (lon, lat, cls, pop, name), cell in zip(items, cells):
            r_km = min(20, max(0.4, math.sqrt(pop) / 60 if pop else PLACE_RADIUS_KM[cls]))
            ry = r_km / 111.32
            disc = shapely.affinity.scale(shapely.Point(lon, lat).buffer(1, 8), ry / math.cos(math.radians(lat)), ry)
            g = cell.intersection(disc).intersection(area)
            if near_mapped is not None:
                g = g.difference(near_mapped)
            parts = [q for q in polygons_of(shapely.make_valid(g.simplify(ry / 15, preserve_topology=True))) if q.area > 0]
            if parts:
                geometry, bbox = as_geometry(parts)
                cities[reg].append({"name": name, "level": None, "approx": True, "geometry": geometry, "bbox": bbox})
                stats["rule 4"] += 1

    # Every region is kept so the country map has no holes; regions without cities are shown but
    # can't be opened. A country without regions (or with just one) lists its cities directly.
    if len(regs) < 2:
        regs = []
        cities = {NOREGION: [c for items in cities.values() for c in items]}
        # Rule 3: a small country with no mapped city (Monaco, Vatican City, ...) is a city of its own.
        if not cities[NOREGION] and km2_of(land, country["bbox"]) <= CITY_REGION_KM2:
            cities[NOREGION] = [{**country, "level": None}]
            stats["rule 3"] += 1
    n_cities = 0
    if not regs:
        n_cities = len(write_places(out / cc / f"{NOREGION}.geojson", cities.get(NOREGION, [])))
    region_props = {}
    # Districts belong to the region their middle lies in.
    by_region = defaultdict(list)
    for d in districts if regs else []:
        g = valid(d)
        if not g.is_empty:
            by_region[region_of(g.representative_point())].append((d, g))
    for geom, r in zip(geoms if regs else [], regs):
        reg, items, ds = r["region"], cities.get(r["region"], []), by_region.get(r["region"], [])
        use = False
        if len(ds) >= 2 and geom.area and not any(c.get("whole_region") for c in items):
            real = [valid(c) for c in items if not c.get("approx")]
            use = (shapely.union_all(real).intersection(geom).area / geom.area if real else 0) < DISTRICT_COVER
        if not use:
            n = len(write_places(out / cc / f"{reg}.geojson", items))
            region_props[reg], n_cities = {"cities": n}, n_cities + n
            continue
        # Rule 5: a district level. Districts are cut to the region; what no district covers
        # becomes "Rest of <region>" (border slivers ignored, as in rule 1).
        entries = []
        for d, g in ds:
            try:
                parts = polygons_of(shapely.make_valid(g.intersection(geom)))
            except shapely.errors.GEOSException:
                parts = polygons_of(shapely.make_valid(shapely.set_precision(g, 1e-6).intersection(shapely.set_precision(geom, 1e-6))))
            if parts:
                geometry, bbox = as_geometry(parts)
                entries.append({"name": d["name"], "geometry": geometry, "bbox": bbox})
        size = max(r["bbox"][2] - r["bbox"][0], r["bbox"][3] - r["bbox"][1]) / 300
        rest = leftover(geom, [valid(e) for e in entries], size, geom.area * 0.005)
        if rest:
            geometry, bbox = as_geometry(rest)
            entries.append({"name": f"Rest of {r['name']}", "geometry": geometry, "bbox": bbox})
        dgeoms = [valid(e) for e in entries]
        dtree = shapely.STRtree(dgeoms)
        members = defaultdict(list)
        for c in items:
            w, so, e, n = c["bbox"]
            pt = shapely.Point((w + e) / 2, (so + n) / 2)
            hit = next((i for i in dtree.query(pt) if dgeoms[i].covers(pt)), None)
            members[int(dtree.nearest(pt) if hit is None else hit)].append(c)
        for i, e in enumerate(entries):
            e["members"] = members.get(i, [])
            e["props"] = {"cities": len(e["members"])}
        written = write_places(out / cc / reg / "districts.geojson", entries)
        for e, f in zip(sorted(entries, key=lambda e: e["name"]), written):
            write_places(out / cc / reg / f"{f['properties']['id']}.geojson", e["members"])
        region_props[reg] = {"cities": len(items), "districts": len(entries)}
        n_cities += len(items)
        stats["rule 5"] += 1
    if regs:
        write(out / cc / "regions.geojson",
              [feature({"id": r["region"], "name": r["name"], **region_props.get(r["region"], {"cities": 0})}, r)
               for r in sorted(regs, key=lambda r: r["name"])])
    cf = feature({"id": cc, "name": country["name"], "regions": len(regs), "cities": n_cities}, country)
    return lighter(cf), dict(stats), n_cities


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("build")
    ap.add_argument("viewer")
    ap.add_argument("--only", help="comma-separated country codes to rebuild (default: all)")
    ap.add_argument("--jobs", type=int, default=os.cpu_count() or 4)
    ap.add_argument("--release", default="2026-11-18.0")
    ap.add_argument("--resimplify", action="store_true", help="ignore the cached simplified shapes")
    args = ap.parse_args()
    build, out = Path(args.build), Path(args.viewer) / "shapes" / "world"
    build.mkdir(parents=True, exist_ok=True)
    t0 = time.time()
    data = load_shapes(build, args.release, args.resimplify)
    districts = load_districts(build, args.release, args.resimplify)

    only = set(args.only.upper().split(",")) if args.only else None
    countries = [c for c in data["countries"] if c["cc"] != "CA" and (only is None or c["cc"] in only)]
    if only is None and out.exists():   # countries no longer in the data
        keep = {c["cc"] for c in countries}
        for d in out.iterdir():
            if d.is_dir() and d.name not in keep:
                shutil.rmtree(d)
    tasks = [(c, data["regions"].get(c["cc"], []), data["localities"].get(c["cc"], []),
              data["points"].get(c["cc"], []), districts.get(c["cc"], []), out) for c in countries]
    # Biggest countries first, so the slow ones don't start last.
    tasks.sort(key=lambda t: -(len(t[2]) + len(t[3])))
    t = time.time()
    results, stats, total = {}, defaultdict(int), 0
    with ProcessPoolExecutor(max_workers=max(1, args.jobs)) as pool:
        for (c, *_), (cf, st, n) in zip(tasks, pool.map(build_country, tasks)):
            results[c["cc"]] = cf
            total += n
            for k, v in st.items():
                stats[k] += v
    print(f"{len(tasks)} countries built in {time.time() - t:.0f}s on {args.jobs} cores", flush=True)

    # The country list: Canada (its own detailed data) plus every other country; with --only,
    # the countries not rebuilt keep their entries.
    previous = {} if only is None else {f["properties"]["id"]: f for f in read(out / "countries.geojson")["features"]}
    ca = next((c for c in data["countries"] if c["cc"] == "CA"), None)
    if ca:
        results.setdefault("CA", lighter(feature({"id": "CA", "name": ca["name"], "regions": 13}, ca)))
    merged = {**previous, **results}
    write(out / "countries.geojson", sorted(merged.values(), key=lambda f: f["properties"]["name"]))
    for k in sorted(stats):
        print(f"{k}: applied {stats[k]} times", flush=True)
    print(f"{len(tasks)} countries, {total} cities written; {time.time() - t0:.0f}s in all", flush=True)


if __name__ == "__main__":
    main()
