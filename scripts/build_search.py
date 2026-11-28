"""Build the place-search index from the published shape files.

    python -P scripts/build_search.py viewer

Reads every country, region, district and city the app can show (the world shapes and Canada's) and
writes viewer/data/search/<key>.json.gz: one small file per two-letter prefix of any word of a
name, so the browser loads only the file for what is typed. Each entry:
    [name, path (the app's #/ route), score, context index, kind]
    [name, path, score, context index, kind, lon, lat, english name (if different)]
kind: 0 country, 1 region, 2 district, 3 city, 4 approximate town (rule 4). Higher scores first:
by kind, then by population (from the Overture places in build/, matched by name inside the city)
or else by size. Context: "Region, Country" shown under the name. Places are also found by their
English name (München: Munich).
Run after the data is rebuilt (extract_world.py, extract.py + pack.py).
"""
import gzip
import json
import math
import os
import re
import sys
import unicodedata
from collections import defaultdict
from urllib.parse import quote


def load(path):
    with gzip.open(path, "rt", encoding="utf-8") as f:
        return json.load(f)["features"]


def norm(s):
    s = unicodedata.normalize("NFKD", s)
    return "".join(c for c in s if not unicodedata.category(c).startswith("M")).lower()


def words(s):
    return [w for w in re.split(r"[\W_]+", norm(s)) if w]


def key_of(w, n=2):
    return "-".join(format(ord(c), "x") for c in w[:n])


SPLIT = 6000      # a two-letter file with more entries than this is split by the third letter


def area_km2(bbox):
    if not bbox:
        return 0
    w, s, e, n = bbox
    if e < w:
        e += 360
    return abs(e - w) * abs(n - s) * 111.32 ** 2 * math.cos(math.radians((s + n) / 2))


WEIGHT = {0: 6, 1: 3, 2: 1.5, 3: 2, 4: 0}


def load_places(build="build"):
    """Overture place points by normalised name: [(lon, lat, population, english name)]."""
    import glob
    files = sorted(glob.glob(os.path.join(build, "overture-places-*.parquet")))
    out = defaultdict(list)
    if not files:
        print("no Overture places in build/: ranking by size only")
        return out
    import duckdb
    rows = duckdb.sql(f"select name, common['en'], population, lon, lat from '{files[-1]}' where name is not null").fetchall()
    for name, en, pop, lon, lat in rows:
        rec = (lon, lat, pop or 0, en if en and en != name else None)
        out[norm(name)].append(rec)
        if en and norm(en) != norm(name):
            out[norm(en)].append(rec)       # our name can be the English one (Addis Ababa)
    return out


def main(viewer):
    shapes = os.path.join(viewer, "shapes")
    world = os.path.join(shapes, "world")
    entries = []          # (name, path, score, context, kind, english)
    places = load_places()

    def add(name, parts, kind, bbox, context, pop=None):
        if not name:
            return
        path = "#/" + "/".join(quote(p, safe="") for p in parts)
        en = None
        if kind >= 3 and bbox:
            w, s_, e, n = bbox
            near = [p for p in places.get(norm(name), ()) if w - 0.05 <= p[0] <= e + 0.05 and s_ - 0.05 <= p[1] <= n + 0.05]
            if near:
                best = max(near, key=lambda p: p[2])
                pop = max(pop or 0, best[2])
                en = next((p[3] for p in near if p[3] and norm(p[3]) != norm(name)), None)
        if kind >= 3:
            # Population, or without one an estimate from the size (about 300 people per km² of
            # its bounding box, at most 100,000: big rural areas aren't big towns), so matched and
            # unmatched places rank alike.
            score = WEIGHT[kind] + 0.8 * math.log10(max(pop or 0, min(area_km2(bbox) * 300, 1e5)) + 1)
        else:
            score = WEIGHT[kind] + math.log10(area_km2(bbox) + 1)
        lon = lat = None
        if bbox:
            w, s_, e, n = bbox
            lon, lat = (w + (e + 360 if e < w else e)) / 2, (s_ + n) / 2
            lon = round(lon - 360 if lon > 180 else lon, 4)
            lat = round(lat, 4)
        entries.append((name, path, round(score, 2), context, kind, en, lon, lat))

    countries = {f["properties"]["id"]: f["properties"] for f in load(os.path.join(world, "countries.geojson.gz"))}
    for cc, c in countries.items():
        add(c["name"], [cc], 0, c.get("bbox"), "Country")
        if cc == "CA":
            provs = {f["properties"].get("id") or f["properties"]["code"]: f["properties"] for f in load(os.path.join(shapes, "provinces.geojson.gz"))}
            for pid, p in provs.items():
                add(p["name"], ["CA", pid], 1, p.get("bbox"), c["name"])
                f = os.path.join(shapes, "cities", f"{pid}.geojson.gz")
                if os.path.exists(f):
                    for city in load(f):
                        q = city["properties"]
                        add(q["name"], ["CA", pid, "_", q["id"]], 3, q.get("bbox"), f"{p['name']}, {c['name']}", q.get("pop"))
            continue
        folder = os.path.join(world, cc)
        if not c.get("regions"):
            f = os.path.join(folder, "_.geojson.gz")
            if os.path.exists(f):
                for city in load(f):
                    q = city["properties"]
                    add(q["name"], [cc, "_", "_", q["id"]], 4 if q.get("approx") else 3, q.get("bbox"), c["name"])
            continue
        f = os.path.join(folder, "regions.geojson.gz")
        if not os.path.exists(f):
            continue
        for reg in load(f):
            r = reg["properties"]
            rid = r.get("id")
            add(r["name"], [cc, rid], 1, r.get("bbox"), c["name"])
            ctx = f"{r['name']}, {c['name']}"
            if r.get("districts"):
                dfile = os.path.join(folder, rid, "districts.geojson.gz")
                if not os.path.exists(dfile):
                    continue
                for dist in load(dfile):
                    d = dist["properties"]
                    add(d["name"], [cc, rid, d["id"]], 2, d.get("bbox"), ctx)
                    cfile = os.path.join(folder, rid, f"{d['id']}.geojson.gz")
                    if os.path.exists(cfile):
                        for city in load(cfile):
                            q = city["properties"]
                            add(q["name"], [cc, rid, d["id"], q["id"]], 4 if q.get("approx") else 3, q.get("bbox"), ctx)
            else:
                cfile = os.path.join(folder, f"{rid}.geojson.gz")
                if os.path.exists(cfile):
                    for city in load(cfile):
                        q = city["properties"]
                        add(q["name"], [cc, rid, "_", q["id"]], 4 if q.get("approx") else 3, q.get("bbox"), ctx)

    # Shard by the first two letters of every word of the name; busy prefixes again by the third
    # letter (their two-letter file then keeps only the top entries, for two-letter searches).
    shards = defaultdict(list)
    for e in entries:
        ws = words(e[0]) + (words(e[5]) if e[5] else [])
        keys = {(key_of(w), w) for w in ws if len(w) >= 2} or ({(key_of(ws[0]), ws[0])} if ws else set())
        seen = set()
        for k, w in keys:
            if k not in seen:
                seen.add(k)
                shards[k].append((e, {x for x in ws if key_of(x) == k}))
    out = os.path.join(viewer, "data", "search")
    os.makedirs(out, exist_ok=True)
    for old in os.listdir(out):
        os.remove(os.path.join(out, old))
    total, files, split = 0, 0, []

    def write(name, list_):
        nonlocal total, files
        list_ = sorted(list_, key=lambda e: -e[2])
        contexts, index, rows = [], {}, []
        for nm, path, score, ctx, kind, en, lon, lat in list_:
            if ctx not in index:
                index[ctx] = len(contexts)
                contexts.append(ctx)
            rows.append([nm, path, score, index[ctx], kind, lon, lat] + ([en] if en else []))
        data = json.dumps({"c": contexts, "e": rows}, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        f = os.path.join(out, f"{name}.json.gz")
        with open(f, "wb") as fh:
            fh.write(gzip.compress(data, 9, mtime=0))
        total += os.path.getsize(f)
        files += 1

    for k, items in shards.items():
        if len(items) <= SPLIT:
            write(k, [e for e, _ in items])
            continue
        split.append(k)
        write(k, sorted((e for e, _ in items), key=lambda e: -e[2])[:300])
        sub = defaultdict(list)
        for e, ws in items:
            for k3 in {key_of(w, 3) for w in ws if len(w) >= 3} or {k + "-"}:
                sub[k3].append(e)
        for k3, list_ in sub.items():
            write(k3, list_)
    with open(os.path.join(out, "index.json.gz"), "wb") as f:
        f.write(gzip.compress(json.dumps({"split": sorted(split)}, separators=(",", ":")).encode(), 9, mtime=0))
    total += os.path.getsize(os.path.join(out, "index.json.gz"))
    print(f"{len(entries)} places in {files} files ({len(split)} prefixes split), {total / 1e6:.1f} MB")


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else "viewer")
