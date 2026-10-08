#!/usr/bin/env python3
"""R-1 verification: before/after status transition for the 149 products whose
edge-remap verdict changed (identity -> honest bake).

BEFORE comes from the 2026-10-08 terminal full-corpus shards; AFTER from a
`scripts/rebased-sweep.ts` re-run over `rc1-verify-149.txt` on the fixed tree.

Usage:
    python scripts/rc1-cross-before-after.py <after-report.json> [outDir]
"""
import collections
import glob
import json
import os
import re
import sys

args = sys.argv[1:]
AFTER = args[0] if args else r"D:/Faicad/faijs-freecad/out/rc1-verify-sweep.json"
OUT = args[1] if len(args) > 1 else r"D:/Faicad/fcstd-port/out"
SWEEP_SHARDS = ["full-0309.log", "full-0309b.log", "full-0309c.log", "full-0309d.log"]
CENSUS_FILES = sorted(glob.glob(r"D:/Faicad/faijs-freecad/out/rc1-g3-census-*.json"))


def norm_rel(p):
    return str(p).replace("\\", "/").lower()


def norm_reason(s):
    """`build: Pad003: no Profile link` -> `build: no Profile link` (per-sample
    object names are noise; the failure MODE is the signal)."""
    s = str(s or "(none)")
    m = re.match(r"^(build|exec):\s*([A-Za-z_]+[0-9]*):\s*(.*)$", s)
    if m:
        return f"{m.group(1)}: {m.group(3)}"
    m = re.match(r"^(build|exec):\s*(.*)$", s)
    if m:
        kind, rest = m.group(1), m.group(2)
        rest = re.sub(r"[A-Za-z_]+[0-9]*\.brp", "<brp>", rest)
        rest = re.split(r":\s*OcctError", rest)[0]
        return f"{kind}: {rest.strip()[:60]}"
    return s[:60]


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
    before = load_sweep()
    with open(AFTER, encoding="utf-8") as fh:
        after_rows = json.load(fh)

    def status_of(r):
        # rebased-sweep's own rule (scripts/rebased-sweep.ts:201)
        if r.get("ran"):
            return "RUN-OK"
        return "RUN-FAIL" if r.get("converted") else "CONV-FAIL(gap)"

    x = collections.Counter()
    regressions = []
    for r in after_rows:
        key = r.get("stem") or r.get("rel")
        b = (before.get(key) or {}).get("status", "NO-BEFORE-ROW")
        a = status_of(r)
        x[(b, a)] += 1
        if b == "RUN-OK" and a != "RUN-OK":
            regressions.append((r.get("rel"), b, a))

    print(f"after rows: {len(after_rows)}")
    print("\nbefore -> after")
    for (b, a), n in sorted(x.items(), key=lambda kv: -kv[1]):
        print(f"  {n:5d}  {b:16s} -> {a}")
    residual_fail = [(r.get("rel"), r.get("runError")) for r in after_rows if status_of(r) == "RUN-FAIL"]
    gap = sum(n for (b, a), n in x.items() if b == "RUN-FAIL" and a == "CONV-FAIL(gap)")
    print(f"\nRUN-FAIL -> explicit gap (the point of the fix): {gap}")
    print(f"RUN-OK lost (regressions): {len(regressions)}")
    for rel, b, a in regressions[:40]:
        print(f"  - {rel}: {b} -> {a}")
    if len(regressions) > 40:
        print(f"  ... and {len(regressions) - 40} more")

    # why did each regression need the identity fallback? Sizes the follow-up
    # (R-1b): a reason is only recoverable if completing the replay yields a
    # fingerprint-verified map, which is per-reason work, not a blanket change.
    census = {}
    for fn in CENSUS_FILES:
        with open(fn, encoding="utf-8") as fh:
            for row in json.load(fh):
                census[norm_rel(row["rel"])] = row
    why = collections.Counter()
    for rel, _b, _a in regressions:
        row = census.get(norm_rel(rel))
        reasons = {
            norm_reason(t.get("swallowed"))
            for t in (row or {}).get("targets", [])
            if t["branch"] == "ok-identity"
        }
        why[", ".join(sorted(reasons)) or "(no identity target on record)"] += 1
    print("\nregressions by the identity reason they relied on (R-1b sizing)")
    for reason, n in why.most_common():
        print(f"  {n:5d}  {reason}")

    print(f"\nresidual RUN-FAIL after the fix: {len(residual_fail)}")
    for rel, err in residual_fail:
        print(f"  - {rel}: {str(err)[:150]}")

    dest = os.path.join(OUT, "rc1-before-after.json")
    with open(dest, "w", encoding="utf-8") as fh:
        json.dump(
            {
                "transitions": {f"{b}->{a}": n for (b, a), n in x.items()},
                "regressions": [{"rel": r, "before": b, "after": a} for r, b, a in regressions],
                "regressionReasons": dict(why),
                "residualRunFail": [
                    {"rel": rel, "runError": err} for rel, err in residual_fail
                ],
                "runFailToGap": gap,
            },
            fh,
            ensure_ascii=False,
            indent=1,
        )
    print("wrote", dest)


if __name__ == "__main__":
    main()
