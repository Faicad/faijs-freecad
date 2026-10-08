"""R-3b: 把「非恒等草图的 PartDesign::Revolution/Groove」画像与终版状态交叉。

目的是量出真实爆炸半径：门禁只在**非恒等 Placement** 时改行为，恒等 Placement
完全不受影响（不重复 place）。所以真回归面 = 画像命中 ∩ 改前 RUN-OK。
"""
import collections
import glob
import json
import os
import sys

sys.stdout.reconfigure(encoding="utf-8")

OUT = r"D:/Faicad/fcstd-port/out"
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

rows = []
for fn in sorted(glob.glob("out/r3b-nonidentity-*.json")):
    rows += json.load(open(fn, encoding="utf-8"))
print("census rows (non-identity PartDesign revolve/groove features):", len(rows))

by_status = collections.Counter()
samples = {}
for r in rows:
    rel = r["rel"]
    st = (merged.get(prod_of.get(rel.replace("\\", "/").lower())) or {}).get("status", "NO-ROW")
    by_status[st] += 1
    if st == "RUN-OK":
        samples.setdefault(st, []).append(rel)

for s, n in by_status.most_common():
    print(f"  {n:5d}  {s}")

rels = sorted(set(samples.get("RUN-OK", [])))
print("\nRUN-OK products touched by the fix:", len(rels))
with open(os.path.join(OUT, "r3b-runok-touched.txt"), "w", encoding="utf-8") as fh:
    fh.write("\n".join(rels) + ("\n" if rels else ""))
for rel in rels[:15]:
    print("   ", rel)
