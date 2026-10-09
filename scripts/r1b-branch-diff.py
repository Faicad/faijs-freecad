#!/usr/bin/env python3
"""R-1b branch diff: before (R-1 census) vs after (re-probe on the fixed tree)
for every no-Profile-link target, and the recovered/new-ok-map product list.

An `ok-identity -> ok-map` transition means the feature now EMITS a remapped
ordinal instead of baking — that is the behaviour change and must be run-verified
(an ok-map whose runtime rebuild diverges would be a RUN-FAIL, i.e. a regression).

Usage:
    python scripts/r1b-branch-diff.py [outDir]
"""
import collections
import glob
import json
import os
import sys

REPO = r"D:/Faicad/faijs-freecad"
OUT = sys.argv[1] if len(sys.argv) > 1 else r"D:/Faicad/fcstd-port/out"


def norm(p):
    return str(p).replace("\\", "/").lower()


def load_census():
    m = {}
    for fn in sorted(glob.glob(os.path.join(REPO, "out", "rc1-g3-census-*.json"))):
        with open(fn, encoding="utf-8") as fh:
            for row in json.load(fh):
                for t in row.get("targets", []):
                    m[(norm(row["rel"]), t["feature"])] = t
    return m


def load_after():
    m = {}
    for fn in sorted(glob.glob(os.path.join(REPO, "out", "r1b-after-*.json"))):
        with open(fn, encoding="utf-8") as fh:
            for row in json.load(fh):
                for t in row.get("targets", []):
                    m[(norm(row["rel"]), t["feature"])] = t
    return m


def main():
    before = load_census()
    after = load_after()
    x = collections.Counter()
    new_okmap = set()
    no_profile_targets = 0
    for (rel, feat), b in before.items():
        if not (b.get("branch") == "ok-identity" and "no Profile link" in str(b.get("swallowed", ""))):
            continue
        no_profile_targets += 1
        a = after.get((rel, feat))
        ab = a.get("branch") if a else "MISSING-AFTER"
        x[(b["branch"], ab)] += 1
        if ab == "ok-map":
            new_okmap.add(rel)
    print(f"no-Profile-link targets: {no_profile_targets}")
    print("before -> after (target level)")
    for (bb, ab), n in sorted(x.items(), key=lambda kv: -kv[1]):
        print(f"  {n:5d}  {bb} -> {ab}")
    print(f"\nproducts with a NEW ok-map target: {len(new_okmap)}")
    dest = os.path.join(OUT, "r1b-new-okmap.txt")
    with open(dest, "w", encoding="utf-8") as fh:
        for rel in sorted(new_okmap):
            fh.write(rel + "\n")
    print("wrote", dest)


if __name__ == "__main__":
    main()