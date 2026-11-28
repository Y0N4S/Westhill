"""Compress the map's data files for publishing: every .geojson and .json under viewer/shapes and
viewer/data becomes a gzip file next to it (name + ".gz") and the original is removed. The app
unpacks them in the browser, so the published site is about a fifth of the size.

Usage: python -P scripts/pack.py [viewer_dir]       (run after scripts/extract.py)
"""
import gzip
import sys
from pathlib import Path


def main():
    viewer = Path(sys.argv[1] if len(sys.argv) > 1 else "viewer")
    before = after = n = 0
    for folder in ("shapes", "data"):
        for f in sorted((viewer / folder).rglob("*")):
            if f.suffix not in (".geojson", ".json") or not f.is_file():
                continue
            raw = f.read_bytes()
            packed = gzip.compress(raw, 9, mtime=0)
            f.with_name(f.name + ".gz").write_bytes(packed)
            f.unlink()
            before, after, n = before + len(raw), after + len(packed), n + 1
    print(f"packed {n} files: {before / 1e6:.0f} MB -> {after / 1e6:.0f} MB")


if __name__ == "__main__":
    main()
