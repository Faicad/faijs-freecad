#!/usr/bin/env python3
"""R-1 decision input #2: is there a REASON-level split inside the identity
fallback that separates the 114 RUN-FAILs from the 35 RUN-OKs?

If yes, the fix can be a narrow static gate (demote only the reasons that are
always fatal) instead of a blanket demotion that pays 35 regressions.

Usage:
    python scripts/rc1-cross-identity-reason.py [outDir]
"""
import collections
import glob
import json
import os
import re
import sys

OUT = sys.argv[1] if len(sys.argv) > 1 else r"D:/Faicad/fcstd-port/out"
CENSUS_FILES = sorted(glob.glob(r"D:/Faicad/faijs-freecad/out/rc1-g3-census-*.json"))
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


def norm_reason(s):
    """`build: Pad003: no Profile link` -> `build: no Profile link`.

    The object name is per-sample noise; the failure MODE is the signal.
    """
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

    cross = collections.Counter()
    for r in rows:
        stem = stem_by_rel.get(norm(r["rel"]))
        row = sweep.get(stem) if stem else None
        status = row.get("status") if row else "NO-SWEEP-ROW"
        for t in r.get("targets", []):
            if t["branch"] != "ok-identity":
                continue
            cross[(norm_reason(t.get("swallowed")), status)] += 1

    print("identity target x reason x terminal-status (feature-level)")
    for (reason, status), n in sorted(cross.items(), key=lambda kv: (-kv[1], kv[0][0])):
        print(f"  {n:5d}  {status:12s} {reason}")

    print("\nreason-level verdict: is any reason 100% fatal (never RUN-OK)?")
    by_reason = collections.defaultdict(collections.Counter)
    for (reason, status), n in cross.items():
        by_reason[reason][status] += n
    for reason, c in sorted(by_reason.items(), key=lambda kv: -sum(kv[1].values())):
        total = sum(c.values())
        ok = c.get("RUN-OK", 0)
        print(f"  total {total:5d}  RUN-OK {ok:4d}  RUN-FAIL {c.get('RUN-FAIL', 0):4d}  "
              f"{'FATAL-ONLY' if ok == 0 else 'mixed'}: {reason}")


if __name__ == "__main__":
    main()
