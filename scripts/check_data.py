"""Check the map's data files before publishing (about a minute):
  - every country, region and city list the app can open has its file, with matching counts
  - ids are unique within each file, shapes are polygons, boxes are sane
  - sizes fit GitHub Pages (whole site under 1 GB, the first-load country file small)
Exits with status 1 if anything is wrong.

Usage: python -P scripts/check_data.py [viewer_dir]
"""
import gzip
import json
import sys
from pathlib import Path

SITE_LIMIT = 1000e6      # GitHub Pages: published site size
FIRST_LOAD = 2e6         # the country file loads on every visit
BIG_FILE = 25e6          # a single file the app may load at once


def main():
    viewer = Path(sys.argv[1] if len(sys.argv) > 1 else "viewer")
    problems, warnings = [], []
    load = lambda p: json.loads(gzip.decompress(p.read_bytes()))

    def check_collection(path, expect=None):
        try:
            fc = load(path)
        except Exception as e:
            problems.append(f"{path}: unreadable ({e})")
            return None
        ids = [f["properties"].get("id") for f in fc["features"]]
        if len(set(ids)) != len(ids):
            problems.append(f"{path}: duplicate ids")
        for f in fc["features"]:
            g, b = f.get("geometry") or {}, f["properties"].get("bbox")
            if g.get("type") not in ("Polygon", "MultiPolygon") or not g.get("coordinates"):
                problems.append(f"{path}: {f['properties'].get('id')} has no polygon")
            if not b or len(b) != 4 or not (-180.01 <= b[0] <= b[2] <= 180.01 and -90 <= b[1] <= b[3] <= 90):
                problems.append(f"{path}: {f['properties'].get('id')} has a bad bbox {b}")
        if expect is not None and len(fc["features"]) != expect:
            problems.append(f"{path}: {len(fc['features'])} features, expected {expect}")
        return fc

    world = viewer / "shapes" / "world"
    countries = check_collection(world / "countries.geojson.gz")
    n_regions = n_districts = n_cities = 0
    for c in (countries or {}).get("features", []):
        p, cc = c["properties"], c["properties"]["id"]
        if cc == "CA":
            continue
        if p.get("regions"):
            regs = check_collection(world / cc / "regions.geojson.gz", p["regions"])
            for r in (regs or {}).get("features", []):
                n_regions += 1
                rp = r["properties"]
                if rp.get("districts"):   # rule 5: a district level, each with its own city list
                    dists = check_collection(world / cc / rp["id"] / "districts.geojson.gz", rp["districts"])
                    in_dists = 0
                    for d in (dists or {}).get("features", []):
                        n_districts += 1
                        if d["properties"]["cities"]:
                            check_collection(world / cc / rp["id"] / f"{d['properties']['id']}.geojson.gz", d["properties"]["cities"])
                            in_dists += d["properties"]["cities"]
                    if dists and in_dists != rp["cities"]:
                        problems.append(f"{cc}/{rp['id']}: districts hold {in_dists} cities, region says {rp['cities']}")
                    n_cities += rp["cities"]
                elif rp["cities"]:
                    check_collection(world / cc / f"{rp['id']}.geojson.gz", rp["cities"])
                    n_cities += rp["cities"]
        elif p.get("cities"):
            check_collection(world / cc / "_.geojson.gz", p["cities"])
            n_cities += p["cities"]

    # Canada: provinces, and a city list for each.
    provs = check_collection(viewer / "shapes" / "provinces.geojson.gz")
    for f in (provs or {}).get("features", []):
        code = f["properties"].get("id") or f["properties"].get("code")
        if not (viewer / "shapes" / "cities" / f"{code}.geojson.gz").exists():
            problems.append(f"Canada: no city file for {code}")

    # Sizes.
    files = [f for f in viewer.rglob("*") if f.is_file() and "tiles" not in f.parts and "dev" not in f.parts]
    total = sum(f.stat().st_size for f in files)
    if total > SITE_LIMIT:
        problems.append(f"site is {total / 1e6:.0f} MB, over GitHub Pages' {SITE_LIMIT / 1e6:.0f} MB")
    first = (world / "countries.geojson.gz").stat().st_size if (world / "countries.geojson.gz").exists() else 0
    if first > FIRST_LOAD:
        warnings.append(f"country file is {first / 1e6:.1f} MB (loads on every visit)")
    for f in files:
        if f.stat().st_size > BIG_FILE:
            warnings.append(f"{f} is {f.stat().st_size / 1e6:.0f} MB")
    plain = [f for f in files if f.suffix in (".geojson", ".json") and ("shapes" in f.parts or "data" in f.parts)]
    if plain:
        problems.append(f"{len(plain)} data files not compressed (run scripts/pack.py), e.g. {plain[0]}")

    print(f"{len(countries['features']) if countries else 0} countries, {n_regions} regions, {n_districts} districts, {n_cities} cities; "
          f"site {total / 1e6:.0f} MB in {len(files)} files")
    for w in warnings[:20]:
        print("warning:", w)
    for p in problems[:50]:
        print("PROBLEM:", p)
    if problems:
        print(f"{len(problems)} problems")
        sys.exit(1)
    print("all good")


if __name__ == "__main__":
    main()
