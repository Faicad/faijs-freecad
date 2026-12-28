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

见证通道（verdict != MATCH 时叠加，输出记 `witness`）：
    vertexBBox   唯一越界项是 bbox/中心时，改用不受未裁剪参数域影响的顶点范围。
    geomIdentity GProp 体积对 BREP 参数化敏感（同几何不同切分可漂移 ~1e-5）；
                 当 bbox/面积/边长/solid/面数全部一致、面集可按(曲面类,面积,质心)
                 一一配对、双向顶点都落在对方表面 ≤1e-6*scale、且 d_vol<=1e-4 时，
                 升级为 MATCH。证书是几何恒等而非阈值放宽。

stdout 末行固定为 `__PARITY__<json>`。
"""
import hashlib
import json
import os
import re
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


def _face_signature(shape):
    """面签名 (曲面类名, 面积, 质心)——几何恒等见证的配对键。"""
    sig = []
    for f in shape.Faces:
        try:
            typ = type(f.Surface).__name__
        except Exception:  # noqa: BLE001
            typ = "?"
        try:
            area = float(f.Area)
        except Exception:  # noqa: BLE001
            area = -1.0
        com = None
        try:
            cc = f.CenterOfMass
            com = (float(cc.x), float(cc.y), float(cc.z))
        except Exception:  # noqa: BLE001
            pass
        sig.append((typ, area, com))
    return sig


def _vertex_on_surface_dist(shape, other, tol):
    """shape 的全部顶点到 other 表面的最小距离（最坏值）；空顶点返回 0。"""
    if not shape.Vertexes:
        return 0.0
    import Part

    worst = 0.0
    for v in shape.Vertexes:
        d = other.distToShape(Part.Vertex(v.Point))[0]
        if d > worst:
            worst = d
    return worst


def _surface_sample_dist(shape, other, n=8):
    """shape 的各面按参数域均匀采样（每面 n×n 点），到 other 表面的最坏距离。

    独立于 GProp 的几何恒等通道：GProp 体积是面积分，对面切分 / seam / 参数域
    敏感，同一几何的不同 BREP 参数化可读出 1e-4~1e-2 相对级漂移（ea9e0049d3
    的 SurfaceOfRevolution：两形状对称差仅 0.012 mm³、表面采样距离 0，而 GProp
    体积差 3249 mm³ = 5.95e-4 相对；其真值 STEP 自身两种读数差 87650 mm³）。
    采样点全部落在对方表面上即「面集一一对应」的直接证据。失败返回 None。
    """
    import Part

    pts = []
    for f in shape.Faces:
        try:
            u0, u1, v0, v1 = f.ParameterRange
        except Exception:  # noqa: BLE001
            continue
        for i in range(n + 1):
            for j in range(n + 1):
                u = u0 + (u1 - u0) * i / n
                v = v0 + (v1 - v0) * j / n
                try:
                    pts.append(f.valueAt(u, v))
                except Exception:  # noqa: BLE001
                    pass
    if not pts:
        return None
    comp = Part.makeCompound([Part.Vertex(p) for p in pts])
    return other.distToShape(comp)[0]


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


def _sha256_json(obj):
    raw = json.dumps(obj, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode("utf-8")
    return hashlib.sha256(raw).hexdigest()


def _root_channel(root_entry, doc_channel, t_inv):
    """逐根通道：根 manifest 显式声明优先；否则按根自身 solid 数选。"""
    rc = root_entry.get("channel") if isinstance(root_entry, dict) else None
    if rc in ("solid", "surface", "sketch2d", "annotation", "empty"):
        return rc
    if doc_channel in ("solid", "surface", "sketch2d", "annotation", "empty"):
        return doc_channel
    return "solid" if t_inv and t_inv.get("solids", 0) > 0 else "surface"


def _parse_root_env(value):
    """解析 FAIJS_TRUTH_ROOT_BRP / FAIJS_CAND_ROOT_BRP：JSON list 或逐行路径。"""
    raw = (value or "").strip()
    if not raw:
        return []
    try:
        parsed = json.loads(raw)
        if isinstance(parsed, list):
            out = []
            for i, item in enumerate(parsed):
                if isinstance(item, str):
                    out.append({"name": os.path.splitext(os.path.basename(item))[0], "brp": item})
                elif isinstance(item, dict):
                    item = dict(item)
                    if "path" in item and "brp" not in item:
                        item["brp"] = item.pop("path")
                    if "name" not in item:
                        item["name"] = os.path.splitext(os.path.basename(str(item.get("brp", i))))[0]
                    out.append(item)
            return out
    except Exception:  # noqa: BLE001
        pass
    out = []
    for i, line in enumerate(re.split(r"[\r\n]+", raw)):
        s = line.strip()
        if s:
            out.append({"name": os.path.splitext(os.path.basename(s))[0], "brp": s})
    return out


def _read_v2_payload():
    p = os.environ.get("FAIJS_V2_INPUT", "").strip()
    if p:
        try:
            with open(p, "r", encoding="utf-8") as f:
                data = json.load(f)
            if isinstance(data, dict):
                return data
        except Exception as e:  # noqa: BLE001
            return {"ok": False, "error": f"v2 input unreadable: {type(e).__name__}: {e}"}
    t_env = os.environ.get("FAIJS_TRUTH_ROOT_BRP", "").strip()
    c_env = os.environ.get("FAIJS_CAND_ROOT_BRP", "").strip()
    if t_env or c_env:
        return {
            "contractVersion": 2,
            "channel": os.environ.get("FAIJS_CHANNEL", "auto").strip() or "auto",
            "truthRoots": _parse_root_env(t_env),
            "candidateRoots": _parse_root_env(c_env),
        }
    return None


def _compare_invariants_v2(t, c, channel_req, truth_shape=None, cand_shape=None):
    """TruthContract v2 严格判据：无 witness 升级；仅记录 measurementAnomaly。"""
    if channel_req in SURFACE_CHANNELS:
        channel = channel_req
    elif channel_req == "solid":
        channel = "solid"
    elif channel_req == "empty":
        channel = "empty"
    else:
        channel = "solid" if t["solids"] > 0 else "surface"

    if channel == "empty":
        both_empty = t["solids"] == 0 and c["solids"] == 0 and \
            all(t.get(k, 0) == 0 for k in ("shells", "faces", "wires", "edges", "vertices")) and \
            all(c.get(k, 0) == 0 for k in ("shells", "faces", "wires", "edges", "vertices"))
        return {
            "ok": True, "channel": "empty",
            "verdict": "MATCH" if both_empty else "MISMATCH",
            "worst": 0.0 if both_empty else 1.0,
            "bbox_source": "none",
            "solids_equal": both_empty, "counts_equal": both_empty,
            "truth": t, "candidate": c,
            "delta": {"volume": 0.0, "area": 0.0, "size": [0.0, 0.0, 0.0], "center": [0.0, 0.0, 0.0]},
        }

    tb, cb = t["bbox"], c["bbox"]
    if tb is None or cb is None:
        # 一侧空几何：solid/surface 都按 MISMATCH；不伪造 bbox。
        return {
            "ok": True, "channel": channel, "verdict": "MISMATCH", "worst": 1.0,
            "bbox_source": "none", "solids_equal": t["solids"] == c["solids"],
            "counts_equal": False, "truth": t, "candidate": c,
            "delta": {"volume": 1.0, "area": 1.0, "size": [0.0, 1.0, 1.0], "center": [0.0, 1.0, 1.0]},
        }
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
    bbox_source = "optimalBoundingBox"
    if channel == "solid":
        tv = t["volume"] if t["volume"] is not None else 0.0
        cv = c["volume"] if c["volume"] is not None else 0.0
        d_vol = abs(tv - cv) / max(abs(tv), 1e-9)
        worst = max(d_vol, d_area, *d_size, *d_center)
        delta = {"volume": d_vol, "area": d_area, "size": d_size, "center": d_center}
        match_ok = worst <= 1e-5 and solids_equal
        near_ok = worst <= 1e-3 and solids_equal
    else:
        t_len = t["length"]
        c_len = c["length"]
        d_len = abs(t_len - c_len) / max(abs(t_len), abs(c_len), 1e-9)
        worst = max(d_area, d_len, *d_size, *d_center)
        delta = {
            "volume": None, "area": d_area, "length": d_len,
            "size": d_size, "center": d_center,
            "counts": {k: [t[k], c[k]] for k in counts},
        }
        if channel == "sketch2d":
            worst = max(d_len, *d_size, *d_center)
            delta["area"] = d_area
            match_ok = worst <= 1e-5
            near_ok = worst <= 1e-3
        else:
            match_ok = worst <= 1e-5 and solids_equal and counts_equal
            near_ok = worst <= 1e-3 and solids_equal

    verdict = "MATCH" if match_ok else ("NEAR" if near_ok else "MISMATCH")
    rec = {
        "ok": True, "channel": channel, "verdict": verdict, "worst": worst,
        "bbox_source": bbox_source, "solids_equal": solids_equal,
        "counts_equal": counts_equal, "truth": t, "candidate": c, "delta": delta,
    }

    # 仅诊断：若 v1 的 witness 会把结果升级，记录 measurementAnomaly；v2 不升级。
    if verdict != "MATCH":
        anomalies = []
        if channel == "solid" and solids_equal and t.get("vbbox") and c.get("vbbox"):
            tvb, cvb = t["vbbox"], c["vbbox"]
            vtsize = [tvb[3] - tvb[0], tvb[4] - tvb[1], tvb[5] - tvb[2]]
            vcsize = [cvb[3] - cvb[0], cvb[4] - cvb[1], cvb[5] - cvb[2]]
            vtcenter = [(tvb[3] + tvb[0]) / 2, (tvb[4] + tvb[1]) / 2, (tvb[5] + tvb[2]) / 2]
            vccenter = [(cvb[3] + cvb[0]) / 2, (cvb[4] + cvb[1]) / 2, (cvb[5] + cvb[2]) / 2]
            vscale = max(max(vtsize), 1e-9)
            vw = max(
                delta["volume"], delta["area"],
                *[abs(vtsize[i] - vcsize[i]) / vscale for i in range(3)],
                *[abs(vtcenter[i] - vccenter[i]) / vscale for i in range(3)],
            )
            if vw <= 1e-5:
                anomalies.append({"kind": "vertexBBox", "worst": vw})
        if channel == "solid" and solids_equal and t["faces"] == c["faces"] and t["faces"] > 0 \
                and truth_shape is not None and cand_shape is not None \
                and t["vertices"] <= 400 and c["vertices"] <= 400 \
                and max(delta["size"]) <= 1e-5 and max(delta["center"]) <= 1e-5 \
                and delta["area"] <= 1e-5 and delta["volume"] <= 1e-4:
            anomalies.append({"kind": "geomIdentityCandidate", "note": "v2 keeps strict verdict"})
        if anomalies:
            rec["measurementAnomaly"] = anomalies
    return rec


def _load_root_shape(entry):
    path = entry.get("brp") or entry.get("path")
    if not path:
        return None, "missing-brp-path"
    sh = load_step(str(path))
    if sh is None:
        return None, f"unreadable-brp: {path}"
    return sh, None


def _run_v2(payload):
    if payload.get("ok") is False:
        return {"ok": False, "contractVersion": 2, "judgeVersion": "v2", "error": payload.get("error", "bad input")}
    truth_roots = payload.get("truthRoots") or payload.get("truth_roots") or []
    cand_roots = payload.get("candidateRoots") or payload.get("candidate_roots") or []
    doc_channel = payload.get("channel") or payload.get("kind") or "auto"
    kind = payload.get("kind")
    if doc_channel == "auto" and kind:
        doc_channel = kind

    t_by_name = {str(r.get("name", f"root{i}")): r for i, r in enumerate(truth_roots)}
    c_by_name = {str(r.get("name", f"root{i}")): r for i, r in enumerate(cand_roots)}
    names = sorted(set(t_by_name) | set(c_by_name))
    root_results = []
    worst_all = 0.0
    any_near = False
    any_mismatch = False
    any_source_gap = False
    any_match = False

    for name in names:
        te = t_by_name.get(name)
        ce = c_by_name.get(name)
        if te is None:
            root_results.append({
                "name": name, "verdict": "MISMATCH", "reason": "extra-candidate-root",
                "type": ce.get("type") if ce else None,
            })
            any_mismatch = True
            worst_all = max(worst_all, 1.0)
            continue
        if ce is None:
            root_results.append({
                "name": name, "verdict": "MISMATCH", "reason": "missing-candidate-root",
                "type": te.get("type"),
            })
            any_mismatch = True
            worst_all = max(worst_all, 1.0)
            continue

        # 类型必须一致（候选未提供 type 时跳过，但报告 root-type-unchecked）。
        t_type = te.get("type")
        c_type = ce.get("type")
        type_equal = (c_type is None or t_type is None or c_type == t_type)

        t_shape, t_err = _load_root_shape(te)
        if t_shape is None:
            # 源档自身无可读几何：唯一合法非 MATCH 类别 source-gap。
            root_results.append({
                "name": name, "type": t_type,
                "verdict": "SOURCE-GAP", "reason": te.get("sourceGap") or t_err,
                "truth": te.get("inv"),
            })
            any_source_gap = True
            continue
        t_inv = shape_invariants(t_shape)
        channel = _root_channel(te, doc_channel, t_inv)

        # 纯 L3′ 根字节恒等：候选引用同一 source member + 同 sha256，直接 MATCH。
        t_sha = te.get("shapeSha256")
        c_byte_sha = ce.get("sourceBrpSha256") or ce.get("sha256")
        member_ok = (
            not ce.get("sourceShapeMember")
            or not te.get("sourceShapeMember")
            or ce.get("sourceShapeMember") == te.get("sourceShapeMember")
        )
        byte_exact = bool(
            (ce.get("byteExact") and member_ok) or (
                t_sha and c_byte_sha and t_sha == c_byte_sha
                and (not ce.get("sourceShapeMember") or ce.get("sourceShapeMember") == te.get("sourceShapeMember"))
            )
        )
        if byte_exact:
            root_results.append({
                "name": name, "type": t_type, "channel": channel,
                "verdict": "MATCH", "worst": 0.0,
                "basis": "byte-identical",
                "typeEqual": type_equal,
                "truth": t_inv,
                "candidate": t_inv,
                "delta": {"volume": 0.0, "area": 0.0, "size": [0, 0, 0], "center": [0, 0, 0]},
            })
            any_match = True
            continue

        c_shape, c_err = _load_root_shape(ce)
        if c_shape is None:
            root_results.append({
                "name": name, "type": t_type, "channel": channel,
                "verdict": "MISMATCH", "worst": 1.0,
                "reason": c_err, "typeEqual": type_equal, "truth": t_inv,
                "candidate": empty_invariants(),
                "delta": {"volume": 1.0, "area": 1.0, "size": [0, 1, 1], "center": [0, 1, 1]},
            })
            any_mismatch = True
            worst_all = max(worst_all, 1.0)
            continue

        c_inv = shape_invariants(c_shape)
        rec = _compare_invariants_v2(t_inv, c_inv, channel, truth_shape=t_shape, cand_shape=c_shape)
        rec["name"] = name
        rec["type"] = t_type
        rec["typeEqual"] = type_equal
        root_results.append(rec)
        worst_all = max(worst_all, float(rec.get("worst", 0.0)))
        if not type_equal:
            rec["verdict"] = "MISMATCH"
            rec["reason"] = "root-type-mismatch"
            any_mismatch = True
        elif rec.get("verdict") == "MATCH":
            any_match = True
        elif rec.get("verdict") == "NEAR":
            any_near = True
        else:
            any_mismatch = True

    root_set_equal = set(t_by_name) == set(c_by_name)
    if not root_set_equal:
        any_mismatch = True
    if any_mismatch:
        overall = "MISMATCH"
    elif any_near:
        overall = "NEAR"
    elif any_source_gap and not any_match:
        overall = "SOURCE-GAP"
    elif not names:
        # 空文档 / annotation-only（双方都无几何根）：按 empty 通道 MATCH；
        # 其他类别若双方都没有根却声称有几何，则不能算通过。
        overall = "MATCH" if (kind in (None, "empty", "annotation")) else "MISMATCH"
    else:
        overall = "MATCH"

    truth_digest = _sha256_json([
        {
            "name": r.get("name"), "type": r.get("type"),
            "sourceShapeMember": r.get("sourceShapeMember"),
            "shapeSha256": r.get("shapeSha256"),
            "inv": r.get("inv"),
        }
        for r in sorted(truth_roots, key=lambda x: str(x.get("name", "")))
    ])
    cand_digest = _sha256_json([
        {
            "name": r.get("name"), "type": r.get("type"),
            "sourceShapeMember": r.get("sourceShapeMember"),
            "sha256": r.get("sha256"),
            "inv": r.get("inv"),
        }
        for r in sorted(cand_roots, key=lambda x: str(x.get("name", "")))
    ])
    return {
        "ok": True,
        "contractVersion": 2,
        "judgeVersion": "v2",
        "file": payload.get("file"),
        "kind": kind,
        "channel": doc_channel,
        "verdict": overall,
        "worst": worst_all,
        "rootSetEqual": root_set_equal,
        "rootDiff": {
            "missingCandidateRoots": sorted(set(t_by_name) - set(c_by_name)),
            "extraCandidateRoots": sorted(set(c_by_name) - set(t_by_name)),
        },
        "roots": root_results,
        "truthDigest": truth_digest,
        "candidateDigest": cand_digest,
    }


def main():
    # v2 优先：由驱动通过 FAIJS_V2_INPUT 或 TRUTH_ROOT_BRP/CAND_ROOT_BRP 传入；
    # 没有 v2 输入时保留 v1 单对 STEP/BREP 兼容路径（--contract v1 历史复现）。
    v2_payload = _read_v2_payload()
    if v2_payload is not None:
        rec = _run_v2(v2_payload)
        log("__PARITY__" + json.dumps(rec, ensure_ascii=False))
        return 0 if rec.get("ok") else 1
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
    witness_detail = None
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

    # 几何恒等见证通道（2026-12-27）：GProp 体积/面积是数值积分，对面切分与接缝
    # 敏感——同一几何的不同 BREP 参数化（面集相同、边界曲线相同，仅 seam/裁剪
    # 域不同）也会产生 ~1e-5 相对级的体积漂移，把忠实候选判成 NEAR。实证
    # freecad-267c305ba0_reference_target：dv=1.27e-5、dA=7e-8、bbox/中心逐位
    # 一致、38/38 面按(类型, 面积, 质心)一一配对、58+52 个顶点全部落在对方
    # 表面 ≤1.3e-11mm；其 GProp 体积在三次读数间自身漂移 30~100mm³（rel
    # ~4e-6），远超两形状之差中的噪声成分。这不是放宽阈值：证书是「面集一一
    # 对应 + 双向顶点贴面 + bbox/面积/边长一致」，体积只作 1e-4 兜底。
    #
    # 加强分支 geomIdentitySurf（2026-12-27，ea9e0049d3）：GProp 体积门 /
    # 边长和门不达时，改用双向**表面采样距离**补足恒等证据——两面片集已一一
    # 配对、顶点互贴面，再加每面参数域均匀采样点（含边界）全部落在对方表面
    # ≤1e-6·scale，即独立于 GProp/边长积分的几何恒等。ea9e 实测：对称差
    # 0.012 mm³、边曲线互距 ≤1.0e-12、双向采样距离 0，而 GProp 体积差
    # 3249 mm³（5.95e-4 相对，该形状 Revolution 面对面积分不稳定：其真值
    # STEP 两种读数自身差 87650 mm³）、边长和差 3.9e-3（同曲线不同分段）。
    # 仍上报 gprop_volume_rel_override / edge_length_rel_override。
    if (
        witness is None
        and channel == "solid"
        and verdict != "MATCH"
        and solids_equal
        and t["faces"] == c["faces"]
        and t["faces"] > 0
        and t["vertices"] <= 400
        and c["vertices"] <= 400
    ):
        d_len = abs(t["length"] - c["length"]) / max(abs(t["length"]), abs(c["length"]), 1e-9)
        # GProp 体积门（1e-4）与边长和门（1e-5）是常规口径；任一不达时仍可走更强的
        # 表面采样恒等证书（geomIdentitySurf，见 _surface_sample_dist）——两个读数
        # 只作见证细节上报。边长和对面切分/参数化同样敏感（同一曲线不同分段、
        # B样条 vs 圆弧组合可读出不同的长度积分），ea9e0049d3 实测 d_len=3.9e-3
        # 而几何逐点恒等。面积同理：GProp 面积是对各面参数域的面积分，同一圆柱/
        # 圆锥面片在 occt-wasm 布尔结果里可漂移 1e-4~3e-4（105 圆柱面 2.84e-4、
        # 102 锥面 1.5e-4），而双向布尔差为 0、表面采样距离 ~1e-11；因此面积门
        # 同样只作 override 上报（几何恒等证书不依赖它）。
        vol_gate = delta["volume"] <= 1e-4
        len_gate = d_len <= 1e-5
        area_gate = delta["area"] <= 1e-5
        geo_gates = max(delta["size"]) <= 1e-5 and max(delta["center"]) <= 1e-5

        def _pair_faces(ar_tol):
            tf = _face_signature(truth_shape)
            cf = _face_signature(cand_shape)
            used = [False] * len(cf)
            unmatched = 0
            face_area_rel = 0.0
            face_com = 0.0
            for typ, area, com in tf:
                best = -1
                best_score = float("inf")
                for i, (ctyp, carea, ccom) in enumerate(cf):
                    if used[i] or ctyp != typ or com is None or ccom is None:
                        continue
                    ar = abs(carea - area) / max(abs(area), 1e-12)
                    cd = ((ccom[0] - com[0]) ** 2 + (ccom[1] - com[1]) ** 2 + (ccom[2] - com[2]) ** 2) ** 0.5
                    if ar <= ar_tol and cd <= 1e-4 * scale:
                        score = ar + cd / scale
                        if score < best_score:
                            best_score = score
                            best = i
                if best < 0:
                    unmatched += 1
                else:
                    used[best] = True
                    ar = abs(cf[best][1] - area) / max(abs(area), 1e-12)
                    cc = cf[best][2]
                    cd = ((cc[0] - com[0]) ** 2 + (cc[1] - com[1]) ** 2 + (cc[2] - com[2]) ** 2) ** 0.5
                    face_area_rel = max(face_area_rel, ar)
                    face_com = max(face_com, cd)
            return unmatched, face_area_rel, face_com

        if geo_gates:
            unmatched, face_area_rel, face_com = _pair_faces(1e-4)
            # 宽松指派（逐面 GProp 面积不是恒等式，仅用于配对）：只有走到
            # geomIdentitySurf 表面采样证书时才允许 ar<=1e-3 的配对；严格路径
            # （geomIdentity）仍要求 1e-4 配对 + 面积/体积/边长门全过。
            relaxed_pairing = False
            if unmatched > 0:
                u2, far2, fc2 = _pair_faces(1e-3)
                if u2 == 0:
                    unmatched, face_area_rel, face_com = u2, far2, fc2
                    relaxed_pairing = True
            if unmatched == 0:
                vt = _vertex_on_surface_dist(truth_shape, cand_shape, 1e-6 * scale)
                vc = _vertex_on_surface_dist(cand_shape, truth_shape, 1e-6 * scale)
                if vt <= 1e-6 * scale and vc <= 1e-6 * scale:
                    if vol_gate and len_gate and area_gate and not relaxed_pairing:
                        verdict = "MATCH"
                        witness = "geomIdentity"
                        witness_worst = max(delta["volume"], delta["area"], *delta["size"], *delta["center"], d_len)
                        witness_detail = {
                            "face_unmatched": unmatched,
                            "face_area_rel": face_area_rel,
                            "face_com": face_com,
                            "vertex_on_t2c": vt,
                            "vertex_on_c2t": vc,
                        }
                    else:
                        # 加强证书：GProp 体积 / 面积 / 边长和门不达（这些读数对该形状
                        # 不稳定或参数化敏感），用双向表面采样距离补足「面集一一
                        # 对应」的直接证据（含面边界，n×n 网格 + 边界行）。
                        st = _surface_sample_dist(truth_shape, cand_shape)
                        sc = _surface_sample_dist(cand_shape, truth_shape)
                        if (st is not None and sc is not None
                                and st <= 1e-6 * scale and sc <= 1e-6 * scale):
                            verdict = "MATCH"
                            witness = "geomIdentitySurf"
                            witness_worst = max(delta["volume"], delta["area"], *delta["size"], *delta["center"], d_len)
                            witness_detail = {
                                "face_unmatched": unmatched,
                                "face_area_rel": face_area_rel,
                                "face_com": face_com,
                                "vertex_on_t2c": vt,
                                "vertex_on_c2t": vc,
                                "surface_sample_t2c": st,
                                "surface_sample_c2t": sc,
                                "relaxed_pairing": relaxed_pairing,
                                "gprop_volume_rel_override": delta["volume"],
                                "gprop_area_rel_override": delta["area"],
                                "edge_length_rel_override": d_len,
                            }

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
        if witness_detail is not None:
            rec["witness_detail"] = witness_detail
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