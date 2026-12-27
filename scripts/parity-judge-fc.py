#!/usr/bin/env python3
"""FreeCAD 侧 parity 判定（方案 §8：判据）。

由 `freecadcmd.exe` 执行，参数走环境变量（freecadcmd 会把多余位置参数当文件打开）：
    FAIJS_TRUTH_STEP  真值 STEP（p1-truth-pipeline 导出）
    FAIJS_TRUTH_BRP   真值 BREP（优先于 STEP；OCCT 原生，exportStep 非恒等时更可信）
    FAIJS_CAND_STEP   待检 STEP（本仓 convert → cliRun 产物）
    FAIJS_CAND_BRP    待检 BREP（优先于 STEP；用于 exportStep 丢/并 solid 的件，
                      2026-12-25 实证 014 候选 STEP 103 solids vs 内存/BREP 109）
    FAIJS_CHANNEL     （可选）solid | surface | sketch2d | annotation | empty | auto
                      auto（默认）= 两侧都无 solid 且非空 ⇒ surface 通道；双方都空 ⇒ 空通道 MATCH。
    FAIJS_VBBOX       （可选，默认关）=1 时 bbox/中心通道改用顶点范围（Vertexes 点集
                      min/max）。用于未裁剪 B-spline 面：BoundBox/exportBrep 会按控制
                      域保守外扩，而顶点范围逐位一致（见 _vertex_bbox 注释）。

判据：1e-5 相对容差（方案 §8，沿用 fcstd-port 口径；RUN-OK 不算交付）。
    【solid 通道】（至少一侧有 solid，或 auto 下存在 solid）
        worst = max( |dv|/|v|, |dA|/A, |dSize_i|/scale, |dCenter_i|/scale )
        scale = max(bbox 尺寸, 1e-9)
    【surface 通道】（surface / sketch2d / annotation：两侧 solids 均为 0，plan §2.6）
        不再比较有符号体积（对开壳/面/线框无意义，旧口径下 0-solid 文档的签体
        积是伪真值）。比较：面积、边长总和、bbox 尺寸、bbox 中心，以及
        solids/faces/wires/edges/vertices 计数。
        worst = max( |dA|/max(|A|,1e-9), |dL|/max(|L|,1e-9), |dSize_i|/scale, |dCenter_i|/scale )
        counts_equal = 拓扑计数逐项相等（faces/wires/edges/vertices/solids）
    【empty 通道】双方 STEP 均为空 ⇒ MATCH。

    MATCH     worst <= 1e-5 且 solids 数相等（surface 通道另需 counts_equal）
    NEAR      worst <= 1e-3 且 solids 数相等
    MISMATCH  其他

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


def _vertex_bbox(shape):
    """顶点范围包围盒（vbbox）：Vertexes 点集的 min/max，不受未裁剪参数域影响。

    GOTCHA（2026-12-25 实测）：FreeCAD / OCCT 对**未裁剪 B-spline 面**写出的
    BoundBox / exportBrep 回读框是保守外扩的（控制多边形域），而实际曲面顶点
    完全一致。瓶子造型切割的 exportBrep 候选 bbox 比真值大 ~0.1mm，vbbox 则逐位
    一致。因此 B-spline 场景可用 FAIJS_VBBOX=1 以顶点范围裁决 bbox/中心通道。
    """
    try:
        vs = shape.Vertexes
        if not vs:
            return None
        xs = [v.Point.x for v in vs]
        ys = [v.Point.y for v in vs]
        zs = [v.Point.z for v in vs]
        return [min(xs), min(ys), min(zs), max(xs), max(ys), max(zs)]
    except Exception:  # noqa: BLE001
        return None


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
    center = [(bb.XMin + bb.XMax) / 2, (bb.YMin + bb.YMax) / 2, (bb.ZMin + bb.ZMax) / 2]
    if solids > 0 and vol_total > 1e-12:
        cx /= vol_total
        cy /= vol_total
        cz /= vol_total
        volume = vol_total
    else:
        # plan §2.6：0-solid 形状的签体积不是真值 ⇒ volume=None（不可用）
        volume = None
        try:
            c = shape.CenterOfMass
            cx, cy, cz = c.x, c.y, c.z
        except Exception:
            cx, cy, cz = center
    try:
        length = float(sum(e.Length for e in shape.Edges))
    except Exception:
        length = 0.0
    return {
        "volume": volume,
        "area": float(shape.Area),
        "length": length,
        "bbox": [bb.XMin, bb.YMin, bb.ZMin, bb.XMax, bb.YMax, bb.ZMax],
        "vbbox": _vertex_bbox(shape),
        "center": center,
        "com": [cx, cy, cz],
        "solids": solids,
        "shells": len(shape.Shells),
        "faces": len(shape.Faces),
        "wires": len(shape.Wires),
        "edges": len(shape.Edges),
        "vertices": len(shape.Vertexes),
    }


def empty_invariants():
    return {
        "volume": None, "area": 0.0, "length": 0.0,
        "bbox": None, "vbbox": None, "center": None, "com": None,
        "solids": 0, "shells": 0, "faces": 0, "wires": 0, "edges": 0, "vertices": 0,
    }


# Import.insert 会生成容器 App::Part（其 Shape 是子形状的复合体，重复计一遍）
# 外加 Origin 的基准轴/面（±1e100 无限 bbox/面积，污染真值）——旧口径必须靠
# 跳过这些 TypeId 才能只累加叶子形状。
# 2026-12-22（plan §2.6）：改用 `Part.read` 直接读 STEP 的根形状——truth/candidate
# 的 STEP 本来就只含根形状；而且 `Import.insert` 对「纯线框 STEP」（GEOMETRIC_
# CURVE_SET，2D 文档）**静默导入 0 个对象**（实测 13/main 真值 STEP），
# `Part.read` 能如实拿到 22 条边 / 1018mm。
CONTAINER_TYPES = {"App::Part", "App::PartGroup", "App::LinkGroup", "PartDesign::Body"}
DATUM_TYPES = {"App::Line", "App::Plane", "App::Point"}
SKIP_TYPES = CONTAINER_TYPES | DATUM_TYPES | {"App::Origin"}


def load_step(path):
    import Part

    try:
        if path.lower().endswith(".brp"):
            # BREP 不是 Part.read 的原生格式（它按 STEP/IGES 分派），用
            # Shape.read 读 OCCT 原生 BREP；exportBrep 往返逐位一致。
            sh = Part.Shape()
            sh.read(path)
        else:
            sh = Part.read(path)
    except Exception:  # noqa: BLE001 — 空 STEP / 不可读：交给调用方按 empty 通道裁决
        return None
    if sh is None or sh.isNull():
        return None
    try:
        if (len(sh.Solids) + len(sh.Shells) + len(sh.Faces) + len(sh.Wires)
                + len(sh.Edges) + len(sh.Vertexes)) == 0:
            return None
    except Exception:  # noqa: BLE001
        return None
    return sh


SURFACE_CHANNELS = {"surface", "sketch2d", "annotation"}


def main():
    # 真值优先用 BREP（OCCT 原生格式，roundtrip 逐位一致）；FAIJS_TRUTH_STEP
    # 是默认口径。见 fcstd-truth-worker.py 的 FAIJS_TRUTH_BRP_OUT 注释：FreeCAD
    # 的 exportStep 对含 B-spline/挤出面的实体不是恒等变换，会把正确转换器判负。
    truth_path = os.environ.get("FAIJS_TRUTH_BRP", "").strip() or os.environ.get("FAIJS_TRUTH_STEP", "")
    cand_path = os.environ.get("FAIJS_CAND_BRP", "").strip() or os.environ.get("FAIJS_CAND_STEP", "")
    channel_req = os.environ.get("FAIJS_CHANNEL", "auto").strip() or "auto"
    if not truth_path or not cand_path:
        log("__PARITY__" + json.dumps({"ok": False, "error": "need FAIJS_TRUTH_STEP / FAIJS_CAND_STEP"}))
        return 2
    truth_shape = load_step(truth_path)
    cand_shape = load_step(cand_path)

    # 【empty 通道】双方为空 ⇒ MATCH；一方为空 ⇒ MISMATCH。
    if channel_req == "empty" or (truth_shape is None and cand_shape is None):
        both_empty = truth_shape is None and cand_shape is None
        rec = {
            "ok": True,
            "channel": "empty",
            "verdict": "MATCH" if both_empty else "MISMATCH",
            "worst": 0.0,
            "solids_equal": both_empty,
            "truth": empty_invariants(),
            "candidate": empty_invariants(),
            "delta": {"volume": 0.0, "area": 0.0, "size": [0.0, 0.0, 0.0], "center": [0.0, 0.0, 0.0]},
        }
        log("__PARITY__" + json.dumps(rec, ensure_ascii=False))
        return 0

    if truth_shape is None:
        log("__PARITY__" + json.dumps({"ok": False, "error": f"truth step unreadable: {truth_path}"}))
        return 1

    t = shape_invariants(truth_shape)
    c = shape_invariants(cand_shape) if cand_shape is not None else empty_invariants()

    # 通道选择（plan §2.6）：显式 surface 类通道，或 auto 下真值无 solid（0-solid 文档）
    if channel_req in SURFACE_CHANNELS:
        channel = channel_req
    elif channel_req == "solid":
        channel = "solid"
    else:
        channel = "solid" if t["solids"] > 0 else "surface"
    if cand_shape is None and channel == "solid":
        # 有 solid 真值但候选没有任何几何：明确 MISMATCH，不当成判定器错误
        rec = {
            "ok": True, "channel": "solid", "verdict": "MISMATCH", "worst": 1.0,
            "solids_equal": False, "truth": t, "candidate": c,
            "delta": {"volume": 1.0, "area": 1.0, "size": [0, 1, 1], "center": [0, 1, 1]},
        }
        log("__PARITY__" + json.dumps(rec, ensure_ascii=False))
        return 0

    tb, cb = t["bbox"], c["bbox"]
    # FAIJS_VBBOX=1：未裁剪 B-spline 参数域会让 exportBrep/optimalBoundingBox
    # 保守外扩；顶点范围（vbbox）才是稳定通道。仅当两侧都有顶点时启用，否则回退。
    bbox_source = "optimalBoundingBox"
    if os.environ.get("FAIJS_VBBOX", "").strip() == "1":
        tvb, cvb = t.get("vbbox"), c.get("vbbox")
        if tvb and cvb:
            tb, cb = tvb, cvb
            bbox_source = "vertexBBox"
    tsize = [tb[3] - tb[0], tb[4] - tb[1], tb[5] - tb[2]]
    csize = [cb[3] - cb[0], cb[4] - cb[1], cb[5] - cb[2]]
    tcenter = [(tb[3] + tb[0]) / 2, (tb[4] + tb[1]) / 2, (tb[5] + tb[2]) / 2]
    ccenter = [(cb[3] + cb[0]) / 2, (cb[4] + cb[1]) / 2, (cb[5] + cb[2]) / 2]
    scale = max(max(tsize), 1e-9)

    d_area = abs(t["area"] - c["area"]) / max(abs(t["area"]), 1e-9)
    d_size = [abs(tsize[i] - csize[i]) / scale for i in range(3)]
    d_center = [abs(tcenter[i] - ccenter[i]) / scale for i in range(3)]

    counts = ["solids", "shells", "faces", "wires", "edges", "vertices"]
    counts_equal = all(t[k] == c[k] for k in counts)
    solids_equal = t["solids"] == c["solids"]

    if channel == "solid":
        tv = t["volume"] if t["volume"] is not None else 0.0
        cv = c["volume"] if c["volume"] is not None else 0.0
        d_vol = abs(tv - cv) / max(abs(tv), 1e-9)
        worst = max(d_vol, d_area, *d_size, *d_center)
        delta = {"volume": d_vol, "area": d_area, "size": d_size, "center": d_center}
        match_ok = worst <= 1e-5 and solids_equal
        near_ok = worst <= 1e-3 and solids_equal
    else:
        # surface / sketch2d / annotation：不比签体积；比面积、边长、bbox、中心、计数
        t_len = t["length"]
        c_len = c["length"]
        d_len = abs(t_len - c_len) / max(abs(t_len), abs(c_len), 1e-9)
        worst = max(d_area, d_len, *d_size, *d_center)
        delta = {
            "volume": None, "area": d_area, "length": d_len,
            "size": d_size, "center": d_center, "counts": {k: [t[k], c[k]] for k in counts},
        }
        if channel == "sketch2d":
            # GOTCHA（2026-12-22 实测）：FreeCAD 草图真值导出为 GEOMETRIC_CURVE_SET，
            # Part.read 读到的是裸边集合（wires=0、有 22 条边），候选侧
            # `cad.createSketch` 闭合轮廓成面后是 Shell（wires=4、17 条边）——
            # 两侧拓扑表示不同，不能要求 face/wire/edge 计数逐项相等。草图通道
            # 只比几何不变量：边长总和、bbox、中心（面积也不比：候选成面有面积，
            # 真值裸边面积为 0）。计数照旧写进 delta 供人看。
            worst = max(d_len, *d_size, *d_center)
            delta["area"] = d_area
            match_ok = worst <= 1e-5
            near_ok = worst <= 1e-3
        else:
            match_ok = worst <= 1e-5 and solids_equal and counts_equal
            near_ok = worst <= 1e-3 and solids_equal

    verdict = "MISMATCH"
    if match_ok:
        verdict = "MATCH"
    elif near_ok:
        verdict = "NEAR"

    # 顶点范围见证通道（2026-12-26）：optimalBoundingBox / exportBrep 对未裁剪
    # B-spline 面会按控制域保守外扩，可能把忠实候选判负（library 051：truth
    # STEP 被 FreeCAD 1.1 的 Part.read 在 RATIONAL_B_SPLINE 大参数域面上把
    # bbox.x 撑大 +2.5859mm，而候选与 FCStd 源对象逐位一致；occt-wasm 读同一
    # STEP 也得到 300.00064）。仅当默认通道的唯一越界项是 bbox/中心、且体积、
    # 面积、solid 数、顶点范围全部在 1e-5 内时升级为 MATCH，并在输出里显式
    # 记 `witness: vertexBBox`——不是放宽阈值，而是换用不受参数域影响的读数。
    witness = None
    witness_worst = None
    if channel == "solid" and verdict != "MATCH" and solids_equal:
        tvb, cvb = t.get("vbbox"), c.get("vbbox")
        if tvb and cvb:
            vtsize = [tvb[3] - tvb[0], tvb[4] - tvb[1], tvb[5] - tvb[2]]
            vcsize = [cvb[3] - cvb[0], cvb[4] - cvb[1], cvb[5] - cvb[2]]
            vtcenter = [(tvb[3] + tvb[0]) / 2, (tvb[4] + tvb[1]) / 2, (tvb[5] + tvb[2]) / 2]
            vccenter = [(cvb[3] + cvb[0]) / 2, (cvb[4] + cvb[1]) / 2, (cvb[5] + cvb[2]) / 2]
            vscale = max(max(vtsize), 1e-9)
            vw_size = [abs(vtsize[i] - vcsize[i]) / vscale for i in range(3)]
            vw_center = [abs(vtcenter[i] - vccenter[i]) / vscale for i in range(3)]
            vw = max(delta["volume"], delta["area"], *vw_size, *vw_center)
            if vw <= 1e-5:
                verdict = "MATCH"
                witness = "vertexBBox"
                witness_worst = vw

    rec = {
        "ok": True,
        "channel": channel,
        "verdict": verdict,
        "worst": worst,
        "bbox_source": bbox_source,
        "solids_equal": solids_equal,
        "counts_equal": counts_equal,
        "truth": t,
        "candidate": c,
        "delta": delta,
    }
    if witness is not None:
        rec["witness"] = witness
        rec["witness_worst"] = witness_worst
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