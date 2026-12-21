#!/usr/bin/env python3
"""faijs→FCStd 反向产物 vs 原始 FCStd 的几何一致性判定（FreeCAD 侧）。

由 `freecadcmd.exe` 执行，参数走环境变量：
    FAIJS_REV_REF     原始 .FCStd（bench 的 fcstd→faijs 输入，truth 口径不强制 recompute）
    FAIJS_REV_CAND    反向产物 .FCStd（打开后 touch 全部对象 + recompute，验证原生可重算）
    FAIJS_REV_RECOMPUTE_REF=1 可选：对原始 FCStd 也 recompute（默认 0，沿用 truth 口径）

输出末行 `__REVPARITY__<json>`：
- ref/cand 各自聚合不变量（volume/area/bbox/com/solids，沿用 fcstd-truth-worker 的
  pick_roots / cumulative PartDesign 去重 / 复合体聚合口径）；
- 判定与 parity-judge-fc.py 一致：worst = max(d_vol, d_area, d_size, d_center)，
  solids 必须相等；worst ≤ 1e-5 → MATCH，≤ 1e-3 → NEAR，否则 MISMATCH；
- candRecompute: 候选文档 touch+recompute 的问题列表（Invalid/Error/空 Shape/异常）。
"""
import json
import os
import sys


def log(msg):
    print(msg, flush=True)


def _geom_bbox(shape):
    try:
        return shape.optimalBoundingBox()
    except Exception:  # noqa: BLE001
        return shape.BoundBox


def shape_invariants(shape):
    vol_total = 0.0
    cx = cy = cz = 0.0
    solids = 0
    for s in shape.Solids:
        v = s.Volume
        if v <= 0:
            continue
        c = s.CenterOfMass
        vol_total += v
        cx += c.x * v
        cy += c.y * v
        cz += c.z * v
        solids += 1
    bb = _geom_bbox(shape)
    if vol_total <= 1e-12:
        vol_total = shape.Volume
        try:
            c = shape.CenterOfMass
            cx, cy, cz = c.x, c.y, c.z
        except Exception:  # noqa: BLE001
            cx, cy, cz = (bb.XMin + bb.XMax) / 2, (bb.YMin + bb.YMax) / 2, (bb.ZMin + bb.ZMax) / 2
    else:
        cx /= vol_total
        cy /= vol_total
        cz /= vol_total
    return {
        "volume": vol_total,
        "area": shape.Area,
        "bbox": [bb.XMin, bb.YMin, bb.ZMin, bb.XMax, bb.YMax, bb.ZMax],
        "com": [cx, cy, cz],
        "solids": solids,
    }


CONTAINER_TYPES = {"App::Part", "App::PartGroup", "App::LinkGroup", "PartDesign::Body"}
DATUM_TYPES = {"App::Line", "App::Plane", "App::Point"}
SKETCH_TYPES = {"Sketcher::SketchObject"}
PURE_CONTAINER_TYPES = {"App::Part", "App::PartGroup", "App::LinkGroup"}


def pick_roots(doc):
    """与 fcstd-truth-worker.py 完全一致的根对象口径。"""
    shape_objs = []
    for o in doc.Objects:
        t = o.TypeId
        if t in PURE_CONTAINER_TYPES or t in DATUM_TYPES or t in SKETCH_TYPES:
            continue
        try:
            sh = o.Shape
        except Exception:  # noqa: BLE001
            continue
        if sh is None or sh.isNull():
            continue
        shape_objs.append(o)
    consumed = set()
    for o in shape_objs:
        for r in o.InList:
            rt = getattr(r, "TypeId", "")
            if rt in PURE_CONTAINER_TYPES or rt in DATUM_TYPES or rt in SKETCH_TYPES:
                continue
            try:
                rsh = r.Shape
            except Exception:  # noqa: BLE001
                continue
            if rsh is not None and not rsh.isNull():
                consumed.add(o.Name)
    return [o for o in shape_objs if o.Name not in consumed]


def drop_cumulative_part_design(entries):
    def is_pd(e):
        return e["type"].startswith("PartDesign::")

    kept = []
    for i, e in enumerate(entries):
        if not is_pd(e) or e["inv"]["volume"] <= 0:
            kept.append(e)
            continue
        superseded = False
        for later in entries[i + 1:]:
            if not is_pd(later) or later["inv"]["volume"] < e["inv"]["volume"] * (1 - 1e-6):
                continue
            a, b = e["inv"]["bbox"], later["inv"]["bbox"]
            tol = 1e-6 * max(1.0, max(abs(v) for v in b))
            if all(a[k] >= b[k] - tol for k in range(3)) and all(
                a[k + 3] <= b[k + 3] + tol for k in range(3)
            ):
                superseded = True
                break
        if not superseded:
            kept.append(e)
    return kept


def aggregate(doc, recompute, terminal=None):
    """返回 (聚合不变量, recompute 诊断)。

    terminal 指定时只取该对象作为最终输出（faijs 的 assembly 终端；中间语句的悬空形状不计入），
    否则走 pick_roots 口径（原始 FCStd 的 Body 容器/根形状）。
    """
    import FreeCAD as App  # noqa: F401

    diag = {"recomputed": False, "problems": [], "objects": len(doc.Objects)}
    if recompute:
        for o in doc.Objects:
            try:
                o.touch()
            except Exception:  # noqa: BLE001
                pass
        try:
            doc.recompute()
            diag["recomputed"] = True
        except Exception as e:  # noqa: BLE001
            diag["problems"].append(f"recompute threw: {type(e).__name__}: {e}")
        for o in doc.Objects:
            try:
                state = list(getattr(o, "State", []))
            except Exception:  # noqa: BLE001
                state = []
            bad = [s for s in state if s in ("Invalid", "Error")]
            if bad:
                diag["problems"].append(f"{o.Name} ({o.TypeId}) state={','.join(state)}")
                continue
            # 仅对有 Shape 属性的建模对象检查空 Shape（容器/基准/草图跳过）。
            if o.TypeId in CONTAINER_TYPES or o.TypeId in DATUM_TYPES or o.TypeId in SKETCH_TYPES:
                continue
            try:
                sh = o.Shape
            except Exception:  # noqa: BLE001
                continue
            if sh is not None and hasattr(o, "Shape") and sh.isNull():
                # Part::Feature/布尔等应为非空；仅记录（可能是被消费的中间空占位）。
                diag["problems"].append(f"{o.Name} ({o.TypeId}) Shape is null")

    if terminal:
        obj = doc.getObject(terminal)
        if obj is None or not hasattr(obj, "Shape") or obj.Shape is None or obj.Shape.isNull():
            diag["problems"].append(f"terminal object {terminal} missing or has null Shape")
            return None, diag
        try:
            inv = shape_invariants(obj.Shape)
        except Exception as e:  # noqa: BLE001
            diag["problems"].append(f"terminal {terminal} Shape invariants failed: {type(e).__name__}: {e}")
            return None, diag
        entries = [{"name": obj.Name, "type": obj.TypeId, "inv": inv}]
    else:
        roots = pick_roots(doc)
        has_container = any(o.TypeId in CONTAINER_TYPES for o in doc.Objects)
        entries = []
        for o in roots:
            try:
                inv = shape_invariants(o.Shape)
            except Exception as e:  # noqa: BLE001
                diag["problems"].append(f"{o.Name} Shape invariants failed: {type(e).__name__}: {e}")
                continue
            entries.append({"name": o.Name, "type": o.TypeId, "inv": inv})
        if not has_container:
            entries = drop_cumulative_part_design(entries)
    if not entries:
        return None, diag
    vol = sum(e["inv"]["volume"] for e in entries)
    area = sum(e["inv"]["area"] for e in entries)
    com = [sum(e["inv"]["com"][k] * e["inv"]["volume"] for e in entries) / vol for k in range(3)] if vol > 1e-12 else [0.0, 0.0, 0.0]
    bb = [
        min(e["inv"]["bbox"][0] for e in entries),
        min(e["inv"]["bbox"][1] for e in entries),
        min(e["inv"]["bbox"][2] for e in entries),
        max(e["inv"]["bbox"][3] for e in entries),
        max(e["inv"]["bbox"][4] for e in entries),
        max(e["inv"]["bbox"][5] for e in entries),
    ]
    solids = sum(e["inv"]["solids"] for e in entries)
    return {
        "volume": vol,
        "area": area,
        "bbox": bb,
        "com": com,
        "solids": solids,
        "members": len(entries),
        "roots": [{"name": e["name"], "type": e["type"], "inv": e["inv"]} for e in entries],
    }, diag


def load_doc(path, recompute, terminal=None):
    import FreeCAD as App

    doc = App.openDocument(path)
    if doc is None:
        return None, None
    try:
        agg, diag = aggregate(doc, recompute, terminal)
        return agg, diag
    finally:
        try:
            App.closeDocument(doc.Name)
        except Exception:  # noqa: BLE001
            pass


def compare(ref, cand):
    tb, cb = ref["bbox"], cand["bbox"]
    tsize = [tb[3] - tb[0], tb[4] - tb[1], tb[5] - tb[2]]
    csize = [cb[3] - cb[0], cb[4] - cb[1], cb[5] - cb[2]]
    tcenter = [(tb[3] + tb[0]) / 2, (tb[4] + tb[1]) / 2, (tb[5] + tb[2]) / 2]
    ccenter = [(cb[3] + cb[0]) / 2, (cb[4] + cb[1]) / 2, (cb[5] + cb[2]) / 2]
    scale = max(max(tsize), 1e-9)
    d_vol = abs(ref["volume"] - cand["volume"]) / max(abs(ref["volume"]), 1e-9)
    d_area = abs(ref["area"] - cand["area"]) / max(abs(ref["area"]), 1e-9)
    d_size = [abs(tsize[i] - csize[i]) / scale for i in range(3)]
    d_center = [abs(tcenter[i] - ccenter[i]) / scale for i in range(3)]
    d_com = [abs(ref["com"][i] - cand["com"][i]) / scale for i in range(3)]
    worst = max(d_vol, d_area, *d_size, *d_center)
    solids_equal = ref["solids"] == cand["solids"]
    verdict = "MISMATCH"
    if worst <= 1e-5 and solids_equal:
        verdict = "MATCH"
    elif worst <= 1e-3 and solids_equal:
        verdict = "NEAR"
    return {
        "verdict": verdict,
        "worst": worst,
        "solids_equal": solids_equal,
        "delta": {"volume": d_vol, "area": d_area, "size": d_size, "center": d_center, "com": d_com},
    }


def main():
    ref_path = os.environ.get("FAIJS_REV_REF", "")
    cand_path = os.environ.get("FAIJS_REV_CAND", "")
    if not ref_path or not cand_path:
        log("__REVPARITY__" + json.dumps({"ok": False, "error": "need FAIJS_REV_REF / FAIJS_REV_CAND"}))
        return 2
    if not os.path.exists(ref_path):
        log("__REVPARITY__" + json.dumps({"ok": False, "error": f"ref not found: {ref_path}"}))
        return 1
    if not os.path.exists(cand_path):
        log("__REVPARITY__" + json.dumps({"ok": False, "error": f"cand not found: {cand_path}"}))
        return 1
    ref_recompute = os.environ.get("FAIJS_REV_RECOMPUTE_REF") == "1"
    ref, ref_diag = load_doc(ref_path, ref_recompute)
    if ref is None:
        log("__REVPARITY__" + json.dumps({"ok": False, "error": f"ref has no readable root shapes: {ref_path}", "refDiag": ref_diag}))
        return 1
    cand, cand_diag = load_doc(cand_path, True, os.environ.get("FAIJS_REV_CAND_TERMINAL") or None)
    if cand is None:
        log("__REVPARITY__" + json.dumps({"ok": False, "error": f"cand has no readable root shapes: {cand_path}", "refDiag": ref_diag, "candDiag": cand_diag}))
        return 1
    rec = {
        "ok": True,
        "ref": ref,
        "candidate": cand,
        "refDiag": ref_diag,
        "candDiag": cand_diag,
    }
    rec.update(compare(ref, cand))
    log("__REVPARITY__" + json.dumps(rec, ensure_ascii=False))
    return 0


try:
    sys.exit(main())
except Exception as e:  # noqa: BLE001
    import traceback

    traceback.print_exc()
    log("__REVPARITY__" + json.dumps({"ok": False, "error": f"{type(e).__name__}: {e}"}))
    sys.exit(1)