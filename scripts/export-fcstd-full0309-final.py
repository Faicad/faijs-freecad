#!/usr/bin/env python3
"""Rebuild the TERMINAL full-corpus verdict from the swept per-batch logs.

The 2026-10-08 full run (faijs 0.30.9) was split across four shards, each a
`rebased-sweep.ts` invocation whose one-JSON-line-per-product stdout was
redirected to a `.log`:

    full-0309.log    first in-process run (died at product 245, 2 GB V8 OOM)
    full-0309b.log   resume after the OOM
    full-0309c.log   pre-hardening shard (old script: no runError field)
    full-0309d.log   the hardened shard — 2914/2914, covers c entirely

The mid-run `full-0309-interim.json` (947/3202) predates the shard finish.
This script merges all four batches (later batch wins per product) and emits
the terminal `full-0309-final.json`:

    { mergedN, buckets, runFailBuckets, boltsAndScrews, g3family, sources }

NOTE on g3family: `interim.json` carried a baseline cross, but the per-sample
G3-5 baseline status is NOT on disk (g3-family-list.json lists 101 samples that
ALL carry an error string — it is not a status table). We therefore emit the
terminal G3 picture only and do NOT fabricate a baseline cross.

Usage:
    python scripts/export-fcstd-full0309-final.py [outDir]
    (default outDir: D:/Faicad/fcstd-port/out)
"""
import collections
import json
import os
import re
import sys

OUT = sys.argv[1] if len(sys.argv) > 1 else r"D:/Faicad/fcstd-port/out"
BATCHES = ["full-0309.log", "full-0309b.log", "full-0309c.log", "full-0309d.log"]
BOLT_PREFIX = "Mechanical Parts/Fasteners/Bolts & Screws"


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


def norm_err(err):
    """Collapse an error string to a signature: strip paths and numbers."""
    text = str(err if err is not None else "(empty)")
    text = re.sub(r"[A-Za-z]:[\\/][^ ]+", "<path>", text)
    text = re.sub(r"\d+", "#", text)
    return text[:110]


def main():
    merged = {}
    for fn in BATCHES:
        merged.update(load(fn))

    buckets = collections.Counter()
    for row in merged.values():
        status = row.get("status")
        buckets["CONV-FAIL(gap)" if status == "CONV-FAIL" else status] += 1

    fail_rows = [r for r in merged.values() if r.get("status") == "RUN-FAIL"]
    run_fail_buckets = collections.Counter(norm_err(r.get("runError")) for r in fail_rows)
    revolve_family = collections.Counter()
    for r in fail_rows:
        if "revolve" in str(r.get("runError", "")):
            parts = str(r.get("rel", "")).replace("\\", "/").split("/")
            revolve_family["/".join(parts[:3])] += 1

    bolts = [r for r in merged.values() if BOLT_PREFIX in str(r.get("rel", ""))]
    bolts_buckets = collections.Counter(r.get("status") for r in bolts)

    g3_stems = set()
    g3_path = os.path.join(OUT, "g3-family-list.json")
    if os.path.exists(g3_path):
        with open(g3_path, encoding="utf-8") as fh:
            for item in json.load(fh):
                stem = item["stem"]
                g3_stems.add(stem[: -len(".fai.zip")] if stem.endswith(".fai.zip") else stem)
    g3_covered = [r for k, r in merged.items() if k in g3_stems]
    g3_buckets = collections.Counter(r.get("status") for r in g3_covered)

    out = {
        "mergedN": len(merged),
        "buckets": dict(buckets),
        "runFailBuckets": dict(run_fail_buckets.most_common()),
        "revolveFailByFamily": dict(revolve_family.most_common()),
        "boltsAndScrews": {"total": len(bolts), "buckets": dict(bolts_buckets)},
        "g3family": {
            "sample": len(g3_stems),
            "covered": len(g3_covered),
            "finalBuckets": dict(g3_buckets),
            "note": "baseline per-sample G3-5 state is not on disk; terminal picture only, no fabricated cross",
        },
        "sources": BATCHES,
    }

    dest = os.path.join(OUT, "full-0309-final.json")
    with open(dest, "w", encoding="utf-8") as fh:
        json.dump(out, fh, ensure_ascii=False, indent=1)
    print(f"wrote {dest}")
    print(json.dumps(out, ensure_ascii=False, indent=1))


if __name__ == "__main__":
    main()