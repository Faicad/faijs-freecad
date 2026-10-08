#!/usr/bin/env python3
"""R-2 input: the Bolts & Screws family (435 samples, 0 RUN-OK) — status split
plus a structural profile of the `Part::Revolution` each sample leans on.

Why it exists: 411 of the 569 terminal RUN-FAILs are one signature
(`revolve: CONSTRUCTION_FAILED`) and 411 of THOSE sit in this one family. The
iron rule wants a convert-time verdict, so before touching code we need to know
whether these are (a) a missing `Part::Revolution` guard (the branch never got
the `profileTouchesRevolveAxis` check its PartDesign siblings have), or (b) a
core revolve construction-dialect difference this repo cannot fix.

The profile is READ-ONLY over `Document.xml`: per sample it reports the
revolution's Source/Base/Axis/Angle, the object-type census of the whole
document, and whether the referenced profile sketch carries a frozen Shape.

Usage:
    python scripts/r2-bolts-profile.py [nSamples] [outDir]
"""
import collections
import json
import os
import re
import sys
import zipfile

OUT = sys.argv[2] if len(sys.argv) > 2 else r"D:/Faicad/fcstd-port/out"
N = int(sys.argv[1]) if len(sys.argv) > 1 else 8
CORPUS = r"D:/Faicad/FreeCAD-library"
BOLT_PREFIX = "Mechanical Parts/Fasteners/Bolts & Screws"
SWEEP_SHARDS = ["full-0309.log", "full-0309b.log", "full-0309c.log", "full-0309d.log"]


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


OBJ_RE = re.compile(r'<Object (name="[^"]+"|type="[^"]+")[^>]*?type="([^"]+)"', re.S)


def object_types(xml):
    """Object name -> type, in document order."""
    out = []
    for m in re.finditer(r'<Object\s+([^>]*)>', xml):
        attrs = dict(re.findall(r'(\w+)="([^"]*)"', m.group(1)))
        if 'type' in attrs:
            out.append((attrs.get('name', '?'), attrs['type']))
    return out


def prop_of(xml, name):
    """The <Object name="X">…</Object> block, or None."""
    i = xml.find('<Object name="%s"' % name)
    if i < 0:
        return None
    j = xml.find('<Object ', i + 1)
    return xml[i:j] if j > 0 else xml[i:]


def prop_value(block, prop):
    m = re.search(r'<Property name="%s"[^>]*>(.*?)</Property>' % re.escape(prop), block, re.S)
    return m.group(1).strip() if m else None


def main():
    sweep = load_sweep()
    bolts = []
    for key, row in sweep.items():
        rel = str(row.get("rel", "")).replace("\\", "/")
        if rel.startswith(BOLT_PREFIX):
            bolts.append(row)
    buckets = collections.Counter(r.get("status") for r in bolts)
    print(f"bolts & screws: {len(bolts)}  {dict(buckets)}")

    fails = [r for r in bolts if r.get("status") == "RUN-FAIL"]
    errs = collections.Counter(str(r.get("runError"))[:60] for r in fails)
    print(f"\nRUN-FAIL {len(fails)} by error prefix")
    for e, n in errs.most_common(5):
        print(f"  {n:5d}  {e}")

    picks = fails[:N]
    for row in picks:
        rel = str(row.get("rel", "")).replace("\\", "/")
        path = os.path.join(CORPUS, rel)
        print(f"\n=== {rel}")
        if not os.path.exists(path):
            print("  MISSING FILE")
            continue
        with zipfile.ZipFile(path) as z:
            names = z.namelist()
            xml = z.read("Document.xml").decode("utf-8", "replace")
        types = object_types(xml)
        census = collections.Counter(t for _n, t in types)
        print(f"  objects: {dict(census)}")
        for name, typ in types:
            if typ in ("Part::Revolution", "PartDesign::Revolution", "PartDesign::Groove"):
                block = prop_of(xml, name) or ""
                print(f"  {name} ({typ}):")
                for p in ("Source", "Base", "Axis", "Angle", "Profile", "Sections", "Solid", "ReferenceAxis"):
                    v = prop_value(block, p)
                    if v is not None:
                        print(f"    {p} = {' '.join(v.split())[:120]}")
        print(f"  zip members: {len(names)} (brp: {sum(1 for n in names if n.endswith('.brp'))})")


if __name__ == "__main__":
    main()
