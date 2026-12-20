#!/usr/bin/env python3
"""FreeCAD 侧 parity 判定（方案 §8：判据）。

由 `freecadcmd.exe` 执行，参数走环境变量（freecadcmd 会把多余位置参数当文件打开）：
    FAIJS_TRUTH_STEP  真值 STEP（p1-truth-pipeline 导出）
    FAIJS_CAND_STEP   待检 STEP（本仓 convert → cliRun 产物）

判据：1e-5 相对容差（方案 §8，沿用 fcstd-port 口径；RUN-OK 不算交付）。
    worst = max( |dv|/|v|, |dA|/A, |dSize_i|/scale, |dCenter_i|/scale )
    scale = max(bbox 尺寸, 1e-9)
    MATCH  worst <= 1e-5
    NEAR   worst <= 1e-3（超出 1e-5 但仍是同一形状量级，供分桶观察）
    MISMATCH 其他
solid 数必须精确相等，不等即 MISMATCH。

stdout 末行固定为 `__PARITY__<json>`。
"""
import json
import os
import sys


def log(msg):
    print(msg, flush=True)


def _geom_bbox(shape):
    """几何（最优）包围盒：B-spline 面必须用 optimalBoundingBox。"""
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
    # BoundBox 对 B-spline 面取控制多边形（保守外扩，可达数十 mm），会让「几何
    # 完全一致」的一对 STEP 被判 MISMATCH。optimalBoundingBox 才是几何不变量，
    # 因此优先用它；老版本 FreeCAD 无该方法时回退 BoundBox。
    bb = _geom_bbox(shape)
    if vol_total <= 1e-12:
        # 零体积形状（面/线框/顶点）没有 CenterOfMass，质心退化为 bbox 中心
        vol_total = shape.Volume
        try:
            c = shape.CenterOfMass
            cx, cy, cz = c.x, c.y, c.z
        except Exception:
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


# Import.insert 会生成容器 App::Part（其 Shape 是子形状的复合体，重复计一遍）
# 外加 Origin 的基准轴/面（±1e100 无限 bbox/面积，污染真值）——两者都必须排除，
# 口径与 fcstd-truth-worker.py 的 pick_roots 一致：只累加叶子形状。
CONTAINER_TYPES = {"App::Part", "App::PartGroup", "App::LinkGroup", "PartDesign::Body"}
DATUM_TYPES = {"App::Line", "App::Plane", "App::Point"}
SKIP_TYPES = CONTAINER_TYPES | DATUM_TYPES | {"App::Origin"}


def load_step(path):
    import FreeCAD as App
    import Part

    doc = App.newDocument("parity")
    import Import
    Import.insert(path, doc.Name)
    shapes = []
    for o in doc.Objects:
        if o.TypeId in SKIP_TYPES:
            continue
        try:
            sh = o.Shape
        except Exception:
            continue
        if sh is not None and not sh.isNull():
            shapes.append(sh)
    if not shapes:
        return None
    return Part.makeCompound(shapes) if len(shapes) > 1 else shapes[0]


def main():
    truth_path = os.environ.get("FAIJS_TRUTH_STEP", "")
    cand_path = os.environ.get("FAIJS_CAND_STEP", "")
    if not truth_path or not cand_path:
        log("__PARITY__" + json.dumps({"ok": False, "error": "need FAIJS_TRUTH_STEP / FAIJS_CAND_STEP"}))
        return 2
    truth_shape = load_step(truth_path)
    if truth_shape is None:
        log("__PARITY__" + json.dumps({"ok": False, "error": f"truth step unreadable: {truth_path}"}))
        return 1
    cand_shape = load_step(cand_path)
    if cand_shape is None:
        log("__PARITY__" + json.dumps({"ok": False, "error": f"candidate step unreadable: {cand_path}"}))
        return 1

    t = shape_invariants(truth_shape)
    c = shape_invariants(cand_shape)
    tb, cb = t["bbox"], c["bbox"]
    tsize = [tb[3] - tb[0], tb[4] - tb[1], tb[5] - tb[2]]
    csize = [cb[3] - cb[0], cb[4] - cb[1], cb[5] - cb[2]]
    tcenter = [(tb[3] + tb[0]) / 2, (tb[4] + tb[1]) / 2, (tb[5] + tb[2]) / 2]
    ccenter = [(cb[3] + cb[0]) / 2, (cb[4] + cb[1]) / 2, (cb[5] + cb[2]) / 2]
    scale = max(max(tsize), 1e-9)

    d_vol = abs(t["volume"] - c["volume"]) / max(abs(t["volume"]), 1e-9)
    d_area = abs(t["area"] - c["area"]) / max(abs(t["area"]), 1e-9)
    d_size = [abs(tsize[i] - csize[i]) / scale for i in range(3)]
    d_center = [abs(tcenter[i] - ccenter[i]) / scale for i in range(3)]
    worst = max(d_vol, d_area, *d_size, *d_center)
    solids_equal = t["solids"] == c["solids"]
    verdict = "MISMATCH"
    if worst <= 1e-5 and solids_equal:
        verdict = "MATCH"
    elif worst <= 1e-3 and solids_equal:
        verdict = "NEAR"

    rec = {
        "ok": True,
        "verdict": verdict,
        "worst": worst,
        "solids_equal": solids_equal,
        "truth": t,
        "candidate": c,
        "delta": {"volume": d_vol, "area": d_area, "size": d_size, "center": d_center},
    }
    log("__PARITY__" + json.dumps(rec, ensure_ascii=False))
    return 0


# freecadcmd 下 __name__ 是文件名主干，无条件执行（同 fcstd-truth-worker.py）。
try:
    sys.exit(main())
except Exception as e:  # noqa: BLE001
    import traceback
    traceback.print_exc()
    log("__PARITY__" + json.dumps({"ok": False, "error": f"{type(e).__name__}: {e}"}))
    sys.exit(1)
