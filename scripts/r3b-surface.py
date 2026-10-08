"""R-3b (2026-10-09): 量出「把草图 Placement 补进 PartDesign::Revolution/Groove」
的回归面——凡是文档里带这两种特征的产品都在此面内，其中改前 RUN-OK 的就是真回归面。

输出：
  D:/Faicad/fcstd-port/out/r3b-surface.txt  全部受影响产品
  D:/Faicad/fcstd-port/out/r3b-runok.txt    改前 RUN-OK 的真回归面
"""
import collections
import json
import os
import sys
import zipfile

sys.stdout.reconfigure(encoding="utf-8")

OUT = r"D:/Faicad/fcstd-port/out"
LIB = r"D:/Faicad/FreeCAD-library"
SHARDS = ["full-0309.log", "full-0309b.log", "full-0309c.log", "full-0309d.log"]

merged = {}
for fn in SHARDS:
    p = os.path.join(OUT, fn)
    if not os.path.exists(p):
        continue
    for line in open(p, encoding="utf-8"):
        line = line.strip()
        if not line.startswith("{"):
            continue
        try:
            r = json.loads(line)
        except Exception:
            continue
        merged[r.get("stem") or r.get("rel")] = r

prod_of = {}
for line in open(r"D:/Faicad/fcstd-port/state/manifest.jsonl", encoding="utf-8"):
    line = line.strip()
    if not line:
        continue
    r = json.loads(line)
    if r.get("product"):
        prod_of[r["rel"].replace("\\", "/").lower()] = r["product"][: -len(".fai.zip")]

hits = []
for rel, prod in prod_of.items():
    p = os.path.join(LIB, rel)
    if not os.path.exists(p):
        continue
    try:
        xml = zipfile.ZipFile(p).read("Document.xml")
    except Exception:
        continue
    if b"PartDesign::Revolution" in xml or b"PartDesign::Groove" in xml:
        hits.append(((merged.get(prod) or {}).get("status", "NO-ROW"), rel))

print("products with PartDesign::Revolution/Groove:", len(hits))
for s, n in collections.Counter(s for s, _ in hits).most_common():
    print(f"  {n:5d}  {s}")

with open(os.path.join(OUT, "r3b-surface.txt"), "w", encoding="utf-8") as fh:
    fh.write("\n".join(rel for _, rel in hits) + "\n")

runok = [rel for s, rel in hits if s == "RUN-OK"]
with open(os.path.join(OUT, "r3b-runok.txt"), "w", encoding="utf-8") as fh:
    fh.write("\n".join(runok) + ("\n" if runok else ""))
print("RUN-OK regression surface:", len(runok))
