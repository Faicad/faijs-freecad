#!/usr/bin/env python3
"""R-1 step 2: pre-filter the corpus down to files that carry a G3 target
(PartDesign/Part Fillet or Chamfer).

Reading 3202 zips and scanning `Document.xml` as TEXT is ~100x cheaper than
parsing + OCCT-replaying them, and the expensive probe only matters for files
that actually have a fillet/chamfer. Output is a corpus-relative path list
(one per line) for `scripts/rc1-g3-remap-probe.ts --only`.

Usage:
    python scripts/rc1-filter-g3-candidates.py [outFile]
"""
import json
import os
import sys
import zipfile

CORPUS = r"D:/Faicad/FreeCAD-library"
MANIFEST = r"D:/Faicad/fcstd-port/state/manifest.jsonl"
OUT = sys.argv[1] if len(sys.argv) > 1 else r"D:/Faicad/fcstd-port/out/rc1-g3-candidates.txt"
# `type="PartDesign::Fillet"` — the Document.xml serialization used by FCStd.
NEEDLES = (
    b'PartDesign::Fillet',
    b'PartDesign::Chamfer',
    b'Part::Fillet',
    b'Part::Chamfer',
)

rels = []
with open(MANIFEST, encoding="utf-8") as fh:
    for line in fh:
        line = line.strip()
        if not line:
            continue
        rels.append(json.loads(line)["rel"])

hits = []
missing = 0
for rel in rels:
    path = os.path.join(CORPUS, rel)
    if not os.path.exists(path):
        missing += 1
        continue
    try:
        with zipfile.ZipFile(path) as z:
            xml = z.read("Document.xml")
    except Exception:
        continue
    if any(n in xml for n in NEEDLES):
        hits.append(rel)

with open(OUT, "w", encoding="utf-8") as fh:
    for rel in hits:
        fh.write(rel.replace("\\", "/") + "\n")
print(f"scanned {len(rels)} manifest rels, missing {missing}, G3 candidates {len(hits)}")
print("wrote", OUT)
