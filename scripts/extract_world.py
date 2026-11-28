"""Country, region and city shapes for the whole world, from Overture Maps divisions
(OpenStreetMap-derived boundaries), for the map's levels above neighbourhoods.

Usage: python -P scripts/extract_world.py <build_dir> <viewer_dir> [release]

Writes, under <viewer_dir>/shapes/world/:
  countries.geojson                every country
  <CC>/regions.geojson             a country's regions (states, provinces, ...)
  <CC>/<REGION>.geojson            a region's cities and towns
Canada is left out below country level: the app uses the detailed Canadian shapes instead.
Shapes are simplified to what the map needs at the zoom they are shown at.
"""
import json
import math
import shutil
import re
import sys
import time
import unicodedata
from collections import defaultdict
from pathlib import Path

import duckdb

RELEASE = sys.argv[3] if len(sys.argv) > 3 else "2026-11-18.0"
SRC = f"s3://overturemaps-us-west-2/release/{RELEASE}/theme=divisions/type=division_area/*"
NOREGION = "_"          # region id for cities of countries without regions
CITY_REGION_KM2 = 5000  # largest region also treated as a city (see below)
DETAIL = {"country": 600, "region": 400, "locality": 150}   # outline points across a shape's width


def slug(text):
    text = unicodedata.normalize("NFKD", text).encode("ascii", "ignore").decode()
    return re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-") or "x"


def rounded(coords):
    """Round coordinates to 5 decimals (about 1 m), recursively."""
    if isinstance(coords[0], (int, float)):
        return [round(coords[0], 5), round(coords[1], 5)]
    return [rounded(c) for c in coords]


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


def write(path, features):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps({"type": "FeatureCollection", "features": features},
                               separators=(",", ":"), ensure_ascii=False), encoding="utf-8")


def lighter(f):
    """The country file loads on every visit: drop specks of islands and simplify further."""
    import shapely
    from shapely.geometry import shape, mapping
    g = shape(f["geometry"])
    w, s, e, n = g.bounds
    size = max(e - w, n - s)
    parts = list(getattr(g, "geoms", [g]))
    big = max(p.area for p in parts)
    parts = [p for p in parts if p.area >= big * 0.0005 or p.area >= (size / 300) ** 2]
    g = shapely.make_valid(shapely.MultiPolygon(parts).simplify(size / 250, preserve_topology=True))
    polys = [p for p in getattr(g, "geoms", [g]) if p.geom_type in ("Polygon", "MultiPolygon")]
    polys = [q for p in polys for q in ([p] if p.geom_type == "Polygon" else p.geoms)]
    g = shapely.MultiPolygon(polys) if len(polys) > 1 else polys[0]
    coords = json.loads(json.dumps(mapping(g)["coordinates"]))
    r4 = lambda c: [round(c[0], 4), round(c[1], 4)] if isinstance(c[0], (int, float)) else [r4(x) for x in c]
    return {**f, "geometry": {"type": g.geom_type, "coordinates": r4(coords)}}


def main():
    build, viewer = Path(sys.argv[1]), Path(sys.argv[2])
    build.mkdir(parents=True, exist_ok=True)
    out = viewer / "shapes" / "world"
    local = build / f"overture-divisions-{RELEASE}.parquet"

    con = duckdb.connect()
    for ext in ("httpfs", "spatial"):
        con.install_extension(ext)
        con.load_extension(ext)
    con.sql("SET s3_region='us-west-2'")

    # Stage 1: download only the land areas of countries, regions and cities.
    if not local.exists():
        t = time.time()
        tmp = local.with_suffix(".tmp")
        con.sql(f"""COPY (
            SELECT id, country, region, subtype, admin_level,
                   names."primary" AS name, names.common AS common, geometry
            FROM read_parquet('{SRC}', hive_partitioning = false)
            WHERE class = 'land' AND subtype IN ('country', 'region', 'locality')
        ) TO '{tmp.as_posix()}' (FORMAT parquet)""")
        tmp.rename(local)
        print(f"downloaded {local.name} in {time.time() - t:.0f}s", flush=True)

    # Stage 2: simplify each shape relative to its own size, then group into files.
    def shapes(subtype):
        detail = DETAIL[subtype]
        rows = con.sql(f"""
            SELECT id, country, region, admin_level, name, common,
                   ST_AsGeoJSON(ST_MakeValid(ST_SimplifyPreserveTopology(geometry,
                       greatest(ST_XMax(geometry) - ST_XMin(geometry), ST_YMax(geometry) - ST_YMin(geometry)) / {detail}))) AS g,
                   ST_XMin(geometry), ST_YMin(geometry), ST_XMax(geometry), ST_YMax(geometry)
            FROM read_parquet('{local.as_posix()}') WHERE subtype = '{subtype}'
        """).fetchall()
        for oid, cc, reg, level, name, common, g, *bbox in rows:
            geom = json.loads(g) if g else None
            if not geom or geom["type"] not in ("Polygon", "MultiPolygon"):
                if geom and geom["type"] == "GeometryCollection":   # keep the polygon parts
                    polys = [p for p in geom["geometries"] if p["type"] in ("Polygon", "MultiPolygon")]
                    coords = [c for p in polys for c in ([p["coordinates"]] if p["type"] == "Polygon" else p["coordinates"])]
                    if not coords:
                        continue
                    geom = {"type": "MultiPolygon", "coordinates": coords}
                else:
                    continue
            en = (common or {}).get("en") if isinstance(common, dict) else None
            yield {"oid": oid, "cc": cc, "region": reg, "level": level, "name": en or name or "?",
                   "geometry": {"type": geom["type"], "coordinates": rounded(geom["coordinates"])},
                   "bbox": [round(b, 5) for b in bbox]}

    def feature(props, s):
        return {"type": "Feature", "properties": {**props, "bbox": s["bbox"]}, "geometry": s["geometry"]}

    import shapely
    from shapely.geometry import shape as to_shape

    t = time.time()
    country_list = [s for s in shapes("country") if s["cc"]]
    regions = defaultdict(list)
    for s in shapes("region"):
        if s["cc"] and s["region"]:
            regions[s["cc"]].append(s)

    # ---------- filling obviously missing pieces (rules 1-3) ----------
    # Rule 1: part of a country covered by none of its regions (e.g. regions created recently and
    # not yet in the data) becomes a region "Rest of <country>", so the country is fully tiled.
    # Slivers along borders (from simplification) are ignored: only pieces that survive shrinking
    # by 1/300 of the country's size, and are at least 0.5% of its area, count.
    filled = 0
    for c in country_list:
        cc, regs = c["cc"], regions.get(c["cc"], [])
        if cc == "CA" or len(regs) < 2:
            continue
        land = shapely.make_valid(to_shape(c["geometry"]))
        gap = land.difference(shapely.union_all([shapely.make_valid(to_shape(r["geometry"])) for r in regs]))
        d = max(c["bbox"][2] - c["bbox"][0], c["bbox"][3] - c["bbox"][1]) / 300
        gap = gap.buffer(-d).buffer(d).intersection(gap)
        pieces = sorted((p for p in polygons_of(gap) if p.area >= land.area * 0.005), key=lambda p: -p.area)
        for i, p in enumerate(pieces, 1):
            parts = polygons_of(shapely.make_valid(p.simplify(d / 2, preserve_topology=True)))
            if not parts:
                continue
            g = parts[0] if len(parts) == 1 else shapely.MultiPolygon(parts)
            regs.append({"oid": None, "cc": cc, "region": f"{cc}-REST{i}", "level": None,
                         "name": f"Rest of {c['name']}" + (f" ({i})" if len(pieces) > 1 else ""),
                         "geometry": {"type": g.geom_type, "coordinates": rounded(geo_coords(g))},
                         "bbox": [round(v, 5) for v in g.bounds]})
            filled += 1
    print(f"rule 1: {filled} uncovered parts of countries added as regions", flush=True)

    # Each city goes to the region it lies in (by location: region codes on cities don't always
    # match the current regions, e.g. after a country redraws them), else the nearest region.
    trees = {}
    for cc, regs in regions.items():
        geoms = [shapely.make_valid(to_shape(r["geometry"])) for r in regs]
        trees[cc] = (shapely.STRtree(geoms), geoms, regs)
    cities = defaultdict(lambda: defaultdict(list))
    for s in shapes("locality"):
        cc = s["cc"]
        if not cc or cc == "CA":
            continue
        reg = NOREGION
        if cc in trees:
            tree, geoms, regs = trees[cc]
            w, so, e, n = s["bbox"]
            pt = shapely.Point((w + e) / 2, (so + n) / 2)
            hits = [i for i in tree.query(pt) if geoms[i].covers(pt)]
            if not hits:
                hits = [tree.nearest(pt)]
            reg = regs[int(hits[0])]["region"]
        cities[cc][reg].append(s)
    print(f"regions and cities read in {time.time() - t:.0f}s", flush=True)

    # Rule 2: a city that is a region of its own (Addis Ababa, Vienna, ...) exists in the data
    # only as the region. So a small region whose mapped towns cover less than half of it is
    # also listed as a city inside itself.
    added = 0
    for cc, (tree, geoms, regs) in trees.items():
        for geom, r in zip(geoms, regs):
            lat = (r["bbox"][1] + r["bbox"][3]) / 2
            km2 = geom.area * 111.32 ** 2 * math.cos(math.radians(lat))
            if not geom.area or km2 > CITY_REGION_KM2 or r["oid"] is None:   # not the filled-in pieces
                continue
            towns = [shapely.make_valid(to_shape(c["geometry"])) for c in cities[cc].get(r["region"], [])]
            covered = shapely.union_all(towns).intersection(geom).area / geom.area if towns else 0
            if covered < 0.5:
                cities[cc][r["region"]].append({**r, "level": r.get("level")})
                added += 1
    print(f"rule 2: {added} small regions also listed as cities", flush=True)

    shutil.rmtree(out, ignore_errors=True)   # no files left from earlier runs
    countries, small = [], 0
    for s in country_list:
        cc = s["cc"]
        if cc == "CA":
            countries.append(feature({"id": cc, "name": s["name"], "regions": 13}, s))
            continue
        # Every region is kept so the country map has no holes; regions without mapped
        # cities are shown but can't be opened.
        regs = regions.get(cc, []) if len(regions.get(cc, [])) >= 2 else []
        if not regs:   # no regions (or just one): the country's cities directly
            cities[cc] = {NOREGION: [c for items in cities[cc].values() for c in items]}
            # Rule 3: a small country with no mapped city (Monaco, Vatican City, ...) is a
            # city of its own.
            lat = (s["bbox"][1] + s["bbox"][3]) / 2
            km2 = shapely.make_valid(to_shape(s["geometry"])).area * 111.32 ** 2 * math.cos(math.radians(lat))
            if not cities[cc][NOREGION] and km2 <= CITY_REGION_KM2:
                cities[cc][NOREGION] = [{**s, "level": None}]
                small += 1
        n_cities = sum(len(v) for v in cities[cc].values())
        countries.append(feature({"id": cc, "name": s["name"], "regions": len(regs), "cities": n_cities}, s))
        if regs:
            write(out / cc / "regions.geojson",
                  [feature({"id": r["region"], "name": r["name"], "cities": len(cities[cc].get(r["region"], []))}, r)
                   for r in sorted(regs, key=lambda r: r["name"])])
        for reg, items in cities[cc].items():
            seen, feats = defaultdict(int), []
            for c in sorted(items, key=lambda c: c["name"]):
                base = slug(c["name"])
                seen[base] += 1
                cid = base if seen[base] == 1 else f"{base}-{seen[base]}"
                feats.append(feature({"id": cid, "name": c["name"], "level": c["level"]}, c))
            write(out / cc / f"{reg}.geojson", feats)
    print(f"rule 3: {small} small countries listed as their own city", flush=True)
    write(out / "countries.geojson", [lighter(f) for f in sorted(countries, key=lambda f: f["properties"]["name"])])
    print(f"{len(countries)} countries, {sum(len(v) for v in regions.values())} regions, "
          f"{sum(len(c) for v in cities.values() for c in v.values())} cities", flush=True)


if __name__ == "__main__":
    main()
