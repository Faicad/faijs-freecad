#!/usr/bin/env python3
"""R-1b cross: for the 62 new-ok-map products, what separates RUN-OK from
RUN-FAIL? Prints one line per product with its run status, run error, and the
per-target (type / base / before-branch / after-branch) so a static gate can be
judged by eye.

Usage: python scripts/r1b-cross-status.py
"""
import collections
import glob
import json
import os

REPO = r"D:/Faicad/faijs-freecad"
OUT = r"D:/Faicad/fcstd-port/out"


def norm(p):
    return str(p).replace("\\", "/").lower()


def load_after():
    m = {}
    for fn in sorted(glob.glob(os.path.join(REPO, "out", "r1b-after-*.json"))):
        with open(fn, encoding="utf-8") as fh:
            for row in json.load(fh):
                m[norm(row["rel"])] = row.get("targets", [])
    return m


def load_before():
    m = {}
    for fn in sorted(glob.glob(os.path.join(REPO, "out", "rc1-g3-census-*.json"))):
        with open(fn, encoding="utf-8") as fh:
            for row in json.load(fh):
                for t in row.get("targets", []):
                    m[(norm(row["rel"]), t["feature"])] = t
    return m


def main():
    with open(os.path.join(REPO, "out", "r1b-newokmap-sweep.json"), encoding="utf-8") as fh:
        sweep = json.load(fh)
    after = load_after()
    before = load_before()

    by_status = collections.Counter()
    gate = collections.Counter()
    for r in sweep:
        rel = norm(r["rel"])
        st = r.get("status") or "?"
        by_status[st] += 1
        targets = after.get(rel, [])
        desc = []
        for t in targets:
            b = before.get((rel, t["feature"]), {})
            desc.append(f"{t['type']}/{t.get('looseTreeRoot') or '-'} base={t['base']} {b.get('branch')}->{t['branch']}")
        # candidate gates: any Pocket/Cut (subtractive) target, loose tree, Part:: fillet
        sub = any(t.get("looseTreeRoot") for t in targets)
        types = {t["type"].split("::")[0] for t in targets}
        gate[(st, "loose" if sub else "body", ",".join(sorted(types)))] += 1
        err = (r.get("runError") or "")[:70]
        print(f"[{st:9s}] {rel}\n            {' | '.join(desc)}  {err}")

    print("\nstatus totals:", dict(by_status))
    print("\n(status, loose/body, feature-kinds) cross:")
    for k, n in sorted(gate.items(), key=lambda kv: -kv[1]):
        print(f"  {n:3d}  {k}")


if __name__ == "__main__":
    main()