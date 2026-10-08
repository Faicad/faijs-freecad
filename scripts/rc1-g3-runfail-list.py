#!/usr/bin/env python3
"""R-1 input: the G3 family's 30 RUN-FAIL samples with their terminal runError.

Reads the same four sweep shards as `export-fcstd-full0309-final.py` (later
shard wins per product), intersects with `g3-family-list.json`, and emits the
RUN-FAIL subset only — one row per sample: stem / rel / runError (full text,
not the normalized signature).

Usage:
    python scripts/rc1-g3-runfail-list.py [outDir]
Writes <outDir>/rc1-g3-runfail.json.
"""
import json
import os
import sys

OUT = sys.argv[1] if len(sys.argv) > 1 else r"D:/Faicad/fcstd-port/out"
BATCHES = ["full-0309.log", "full-0309b.log", "full-0309c.log", "full-0309d.log"]


def load(fn):
    rows = {}
    path = os.path.join(OUT, fn)
    if not os.path.exists(path):
        return rows
    with open(path, encoding="utf-8") as fh:
        for line in fh:
            line = line.strip()
            if not line.startswith("{"):
                continue
            try:
                row = json.loads(line)
            except json.JSONDecodeError:
                continue
            rows[row.get("stem") or row.get("rel")] = row
    return rows


def main():
    merged = {}
    for fn in BATCHES:
        merged.update(load(fn))

    g3_path = os.path.join(OUT, "g3-family-list.json")
    stems = []
    with open(g3_path, encoding="utf-8") as fh:
        for item in json.load(fh):
            s = item["stem"]
            stems.append(s[: -len(".fai.zip")] if s.endswith(".fai.zip") else s)

    fail = []
    for s in stems:
        row = merged.get(s)
        if row and row.get("status") == "RUN-FAIL":
            fail.append({"stem": s, "rel": row.get("rel"), "runError": row.get("runError")})

    dest = os.path.join(OUT, "rc1-g3-runfail.json")
    with open(dest, "w", encoding="utf-8") as fh:
        json.dump(fail, fh, ensure_ascii=False, indent=1)
    print("wrote", dest, len(fail))
    # the sweep probe consumes corpus-relative paths, one per line
    list_dest = os.path.join(OUT, "rc1-g3-30.txt")
    with open(list_dest, "w", encoding="utf-8") as fh:
        for r in fail:
            fh.write(str(r["rel"]).replace("\\", "/") + "\n")
    print("wrote", list_dest)
    for r in fail:
        print(r["stem"], "|", r["rel"], "|", str(r["runError"])[:160])


if __name__ == "__main__":
    main()
