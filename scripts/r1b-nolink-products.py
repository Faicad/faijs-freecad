#!/usr/bin/env python3
"""R-1b impact surface: every product whose fillet/chamfer replay hit the
`no Profile link` infrastructure failure (the Pad/Pocket `Sketch` spelling)
under the R-1 census.

Before R-1b those replays could not run (R-1 already turned them honest-bake);
after R-1b a completed replay that fingerprint-matches becomes ok-map and
switches the feature from bake to remap emission. This list is the exact set
whose convert-time verdict can change — the regression check must cover it,
not just the 21 recovered RUN-OK.

Usage:
    python scripts/r1b-nolink-products.py [outDir]
"""
import glob
import json
import os
import sys

REPO = r"D:/Faicad/faijs-freecad"
OUT = sys.argv[1] if len(sys.argv) > 1 else r"D:/Faicad/fcstd-port/out"


def main():
    prods = set()
    for fn in sorted(glob.glob(os.path.join(REPO, "out", "rc1-g3-census-*.json"))):
        with open(fn, encoding="utf-8") as fh:
            for row in json.load(fh):
                for t in row.get("targets", []):
                    if t.get("branch") == "ok-identity" and "no Profile link" in str(t.get("swallowed", "")):
                        prods.add(row["rel"])
                        break
    dest = os.path.join(OUT, "r1b-nolink-products.txt")
    with open(dest, "w", encoding="utf-8") as fh:
        for rel in sorted(prods):
            fh.write(rel.replace("\\", "/") + "\n")
    print(f"products with a no-Profile-link target: {len(prods)}")
    print("wrote", dest)


if __name__ == "__main__":
    main()