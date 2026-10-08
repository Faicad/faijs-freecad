#!/usr/bin/env python3
"""R-4 入口：把 R-1 / R-3 两批复测结果叠加到终版 3202，算出残余 RUN-FAIL 名单。

用法： python scripts/r4-project-remaining.py [outList]

- before： D:/Faicad/fcstd-port/out/full-0309*.log（四批 sweep 分片）
- after ： out/rc1-verify-sweep.json (149) + out/rc1-verify-risky.json (4) + out/r2-bolts-sweep.json (435)
- 单调性依据：两处修复都只「收回发射许可」（恒等回退 → 显式 gap；退化 revolve → place 后发射），
  未复测的产品状态不可能变好，故未覆盖者沿用 before。
"""
import collections
import json
import os
import sys

sys.stdout.reconfigure(encoding="utf-8")

ROOT = r"D:/Faicad/faijs-freecad"
OUT = r"D:/Faicad/fcstd-port/out"
SHARDS = ["full-0309.log", "full-0309b.log", "full-0309c.log", "full-0309d.log"]


def load_before():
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
    return merged


def status(r):
    if r.get("ran"):
        return "RUN-OK"
    if r.get("converted"):
        return "RUN-FAIL"
    return "CONV-FAIL(gap)"


def main():
    before = load_before()
    manifest = []
    for line in open(os.path.join(os.path.dirname(OUT), "state/manifest.jsonl"), encoding="utf-8"):
        line = line.strip()
        if not line:
            continue
        r = json.loads(line)
        if r.get("rel") and r.get("product"):
            manifest.append((r["rel"].replace("\\", "/"), r["product"][: -len(".fai.zip")]))

    after = {}
    for fn in ["out/rc1-verify-sweep.json", "out/rc1-verify-risky.json", "out/r2-bolts-sweep.json"]:
        p = os.path.join(ROOT, fn)
        if not os.path.exists(p):
            print("MISSING", fn)
            continue
        for r in json.load(open(p, encoding="utf-8")):
            after[r.get("stem") or r.get("rel")] = r

    rows = []
    for rel, stem in manifest:
        b = before.get(stem)
        bstat = b.get("status") if b else "NO-ROW"
        a = after.get(stem)
        astat = status(a) if a else bstat
        err = ""
        if a is not None:
            err = a.get("runError") or a.get("error") or a.get("convertError") or ""
        else:
            err = (b or {}).get("runError") or (b or {}).get("error") or ""
        rows.append({"rel": rel, "stem": stem, "before": bstat, "after": astat, "err": err})

    c = collections.Counter(r["after"] for r in rows)
    print("=== 投影（R-1 + R-3 叠加后，3202） ===")
    for k, v in sorted(c.items(), key=lambda kv: -kv[1]):
        print(f"  {v:6d}  {k}")

    x = collections.Counter((r["before"], r["after"]) for r in rows)
    print("\n=== before -> after ===")
    for (b, a), n in sorted(x.items(), key=lambda kv: -kv[1]):
        if b != a:
            print(f"  {n:6d}  {b:16s} -> {a}")

    remain = [r for r in rows if r["after"] == "RUN-FAIL"]
    print(f"\n=== 残余 RUN-FAIL {len(remain)} ===")
    # 归一化签名
    buckets = collections.Counter()

    def sig(e):
        e = (e or "").strip().replace("\n", " ")
        for key in ["CONSTRUCTION_FAILED", "E_FILLET_RADIUS_TOO_LARGE", "E_OP",
                    "out of range", "no role lineage", "no role table",
                    "No statements to export", "are 2D (no solid)"]:
            if key in e:
                callee = ""
                if ":" in e:
                    head = e.split(":", 1)[0].strip()
                    if len(head) < 24:
                        callee = head
                return f"{callee}: {key}" if callee else key
        return (e[:60] if e else "(no error text)")

    for r in remain:
        buckets[sig(r["err"])] += 1
    for k, v in buckets.most_common():
        print(f"  {v:4d}  {k}")

    dest = sys.argv[1] if len(sys.argv) > 1 else os.path.join(OUT, "r4-remaining.txt")
    with open(dest, "w", encoding="utf-8") as fh:
        fh.write("\n".join(r["rel"] for r in remain) + ("\n" if remain else ""))
    jd = os.path.join(ROOT, "out/r4-remaining.json")
    with open(jd, "w", encoding="utf-8") as fh:
        json.dump(remain, fh, ensure_ascii=False, indent=1)
    print(f"\nwrote {dest} ({len(remain)}) and {jd}")
    for r in remain:
        print(f"  {r['before']:16s} | {sig(r['err'])[:44]:46s} | {r['rel']}")


if __name__ == "__main__":
    main()
