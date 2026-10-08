#!/usr/bin/env python3
"""R-1 decision input: what does the G3-5 identity fallback actually BUY?

Crosses the per-file edge-remap branches (rc1-g3-remap-probe.ts shards) with the
terminal full-corpus status (full-0309-final shards). The number that decides
the fix shape is: **how many RUN-OK products rely on an identity fallback** —
those are exactly the products a blanket "identity ⇒ honest bake" would turn
into gaps.

Usage:
    python scripts/rc1-cross-identity-cost.py <census.json>... [outDir]
"""
import collections
import glob
import json
import os
import sys

args = sys.argv[1:]
OUT = args.pop() if args and not args[-1].endswith(".json") else r"D:/Faicad/fcstd-port/out"
CENSUS_FILES = args or sorted(glob.glob(r"D:/Faicad/faijs-freecad/out/rc1-g3-census-*.json"))
SWEEP_SHARDS = ["full-0309.log", "full-0309b.log", "full-0309c.log", "full-0309d.log"]
MANIFEST = r"D:/Faicad/fcstd-port/state/manifest.jsonl"


def norm(p):
    return p.replace("\\", "/").lower()


def load_sweep():
    merged = {}
    for fn in SWEEP_SHARDS:
        path = os.path.join(OUT, fn)
        if not os.path.exists(path):
            continue
        with open(path, encoding="utf-8") as fh:
            for line in fh:
                line = line.strip()
                if not line.startswith("{"):
                    continue
                try:
                    row = json.loads(line)
                except json.JSONDecodeError:
                    continue
                merged[row.get("stem") or row.get("rel")] = row
    return merged


def main():
    sweep = load_sweep()
    stem_by_rel = {}
    with open(MANIFEST, encoding="utf-8") as fh:
        for line in fh:
            line = line.strip()
            if not line:
                continue
            rec = json.loads(line)
            if rec.get("rel") and rec.get("product"):
                stem_by_rel[norm(rec["rel"])] = rec["product"][: -len(".fai.zip")]

    rows = []
    for fn in CENSUS_FILES:
        with open(fn, encoding="utf-8") as fh:
            rows.extend(json.load(fh))

    def worst(targets):
        if not targets:
            return "none"
        branches = {t["branch"] for t in targets}
        if "fail" in branches:
            return "fail"
        if "ok-identity" in branches:
            return "ok-identity"
        return "ok-map"

    by_branch_status = collections.Counter()
    identity_run_ok = []
    identity_run_fail = []
    for r in rows:
        stem = stem_by_rel.get(norm(r["rel"]))
        row = sweep.get(stem) if stem else None
        status = row.get("status") if row else "NO-SWEEP-ROW"
        b = worst(r.get("targets", []))
        by_branch_status[(b, status)] += 1
        if b == "ok-identity":
            if status == "RUN-OK":
                identity_run_ok.append(r["rel"])
            elif status == "RUN-FAIL":
                identity_run_fail.append(r["rel"])

    print(f"census files: {len(CENSUS_FILES)}  rows: {len(rows)}")
    print("\nworst-branch x terminal-status")
    for (b, s), n in sorted(by_branch_status.items(), key=lambda kv: (-kv[1])):
        print(f"  {b:12s} {s:16s} {n}")
    print(f"\nREGRESSION COST of blanket bake (identity + RUN-OK): {len(identity_run_ok)}")
    print(f"RUN-FAIL explained by identity: {len(identity_run_fail)}")
    # the re-verification target list: every product whose verdict CHANGES
    # under the fix (identity -> bake), i.e. the before/after measurement set
    verify = sorted(set(identity_run_ok) | set(identity_run_fail))
    vdest = os.path.join(OUT, "rc1-verify-149.txt")
    with open(vdest, "w", encoding="utf-8") as fh:
        for rel in verify:
            fh.write(rel.replace("\\", "/") + "\n")
    print(f"verify list: {vdest} ({len(verify)} products)")

    dest = os.path.join(OUT, "rc1-identity-cost.json")
    with open(dest, "w", encoding="utf-8") as fh:
        json.dump(
            {
                "rows": len(rows),
                "byBranchStatus": {f"{b}|{s}": n for (b, s), n in by_branch_status.items()},
                "identityRunOk": sorted(identity_run_ok),
                "identityRunFail": sorted(identity_run_fail),
            },
            fh,
            ensure_ascii=False,
            indent=1,
        )
    print("wrote", dest)


if __name__ == "__main__":
    main()
