#!/usr/bin/env python3
"""FreeCAD 侧真值导出 worker（方案 §8：truth 生成）。

由 `freecadcmd.exe` 执行（本机 FreeCAD 1.1.4），参数走环境变量：
    FAIJS_TRUTH_SRC  语料 .FCStd 绝对路径
    FAIJS_TRUTH_OUT  真值 STEP 输出绝对路径
    freecadcmd.exe scripts/fcstd-truth-worker.py

为什么用真 FreeCAD 而不是直接读 FCStd 内嵌 `.brp`：
  - 内嵌成员是「落盘快照」，聚合口径要自己实现（根对象判定、放置、累计式
    PartDesign 去重）；FreeCAD 打开文档后 `Shape` 即显示口径的最终几何，
    与库内导出 STL/STEP 同源（见 faijs-freecad 长期记忆：此类文档的
    Document Placement 不是叠加变换，内嵌 .brp 读入即显示口径）。
  - 避免第二套 OCP 解释器依赖（旧 export-fcstd-truth.py 需要 cadquery-env）。

真值口径（与 fcstd-port 旧 truth 对齐）：
  - 根对象 = 有 Shape 且未被其他**有 Shape 的对象**引用者（容器 App::Part /
    PartGroup / PartDesign::Body 不消费子特征——它们在 Document.xml 里没有
    Shape 属性；Body 虽有 Shape 但语义是 Tip 结果，显式排除）；
  - 无容器的遗留 PartDesign 链按「被后序根包含（体积+bbox）」去重，防累计重复计数；
  - 不变量：逐 solid 体积累加 / 面积 / bbox / 质量加权质心 / solid 数；
  - 产物：根形状复合体的 STEP（供 parity 复核）+ 一条 JSON 记录。

stdout 末行固定为 `__TRUTH__<json>`，驱动只认这个标记，FreeCAD 横幅不会污染解析。
"""
import hashlib
import json
import os
import re
import sys
import tempfile
import zipfile

import Part


CONTRACT_VERSION = 2
JUDGE_VERSION = "v2"


def sha256_file(path):
    h = hashlib.sha256()
    try:
        with open(path, "rb") as f:
            for chunk in iter(lambda: f.read(1024 * 1024), b""):
                h.update(chunk)
        return h.hexdigest()
    except OSError:
        return None


def freecad_version(App):
    """FreeCAD/OCCT 版本写进真值 manifest（验收环境钉死版本）。"""
    try:
        v = App.Version()
        if isinstance(v, (list, tuple)):
            return ".".join(str(x) for x in v[:4])
        return str(v)
    except Exception:  # noqa: BLE001
        return "unknown"


def _xml_shape_members(src):
    """从 FCStd 的 Document.xml 读取每个对象的 `Shape file=` 成员名。

    这是 RootManifest 的 `sourceShapeMember` 字段：它声明根的保存态形状到底
    落在 ZIP 的哪个 `.brp` 资产里。解析失败（坏档）不抛——由调用方按 null
    记录并进入 source-gap 审计，不让 truth worker 整件崩掉。
    """
    out = {}
    try:
        with zipfile.ZipFile(src) as z:
            if "Document.xml" not in z.namelist():
                return out
            raw = z.read("Document.xml")
        import xml.etree.ElementTree as ET

        root = ET.fromstring(raw)
        for obj in root.iter("Object"):
            name = obj.get("name")
            if not name:
                continue
            member = None
            props = obj.find("Properties")
            if props is not None:
                for prop in props.findall("Property"):
                    if prop.get("name") != "Shape":
                        continue
                    part = prop.find("Part")
                    if part is not None and part.get("file"):
                        member = part.get("file")
                        break
            if member:
                out[name] = member
    except Exception:  # noqa: BLE001
        return out
    return out


def _placement_matrix(obj):
    try:
        m = obj.Placement.toMatrix()
        return [getattr(m, k) for k in (
            "A11", "A12", "A13", "A14",
            "A21", "A22", "A23", "A24",
            "A31", "A32", "A33", "A34",
            "A41", "A42", "A43", "A44",
        )]
    except Exception:  # noqa: BLE001
        return None


def _has_nonnull_shape(obj):
    try:
        sh = obj.Shape
        return sh is not None and not sh.isNull()
    except Exception:  # noqa: BLE001
        return False


def _composite_info(obj):
    """组合根的成员/重复度（Group 优先，其次 OutList 中的 Shape 成员）。"""
    names = []
    try:
        group = getattr(obj, "Group", None)
        if isinstance(group, (list, tuple)):
            for m in group:
                if m is obj:
                    continue
                if getattr(m, "TypeId", "") in DATUM_TYPES or getattr(m, "TypeId", "") in SKETCH_TYPES:
                    continue
                if _has_nonnull_shape(m):
                    names.append(m.Name)
    except Exception:  # noqa: BLE001
        pass
    if not names:
        try:
            for m in getattr(obj, "OutList", []) or []:
                if m is obj:
                    continue
                if getattr(m, "TypeId", "") in DATUM_TYPES or getattr(m, "TypeId", "") in SKETCH_TYPES:
                    continue
                if _has_nonnull_shape(m):
                    names.append(m.Name)
        except Exception:  # noqa: BLE001
            pass
    multiplicity = {}
    for n in names:
        multiplicity[n] = multiplicity.get(n, 0) + 1
    return {"memberNames": names, "multiplicity": multiplicity, "memberTransforms": {}}


def _root_kind(inv, sketch_fallback=False):
    if inv["solids"] > 0:
        return "solid"
    if sketch_fallback:
        return "sketch2d"
    if inv["faces"] > 0 or inv["shells"] > 0 or inv["wires"] > 0:
        return "surface"
    if inv["edges"] > 0 or inv["vertices"] > 0:
        return "annotation"
    return "empty"


def _export_root_brep(shape, path):
    """逐根 exportBrep；返回 (ok, error)。FreeCAD 的 exportBrep 往返逐位恒等。"""
    try:
        shape.exportBrep(path)
        ok = exists_nonempty(path)
        return ok, ("" if ok else "exportBrep returned but file missing/empty")
    except Exception as e:  # noqa: BLE001
        return False, f"{type(e).__name__}: {e}"


def exists_nonempty(path):
    try:
        return os.path.exists(path) and os.path.getsize(path) > 0
    except OSError:
        return False


def log(msg):
    print(msg, flush=True)


def shape_invariants(shape):
    """逐 solid 累积（compound 上直接算体积在 OCCT 上不可靠，见旧 truth 工具注释）。

    GOTCHA：FreeCAD 的 `Shape.CenterOfMass` 并非所有形状都有——顶点
    （`Part::Vertex`）、纯线框/面复合体（`Part.Compound`）会抛 AttributeError。
    零体积时质心退化为 bbox 中心（对体积无贡献的形状，质心不参与 parity 判据）。

    2026-12-22（plan §2.6）：0-solid 形状的 `volume` 记 None（不可用），不再用
    有符号体积冒充真值；同时给出 faces/wires/edges/vertices/shells、length、
    bbox 中心 `center`，供 2D/surface 通道比较。
    """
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
    bb = shape.BoundBox
    center = [(bb.XMin + bb.XMax) / 2, (bb.YMin + bb.YMax) / 2, (bb.ZMin + bb.ZMax) / 2]
    if solids > 0 and vol_total > 1e-12:
        cx /= vol_total
        cy /= vol_total
        cz /= vol_total
        volume = vol_total
    else:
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
        "center": center,
        "com": [cx, cy, cz],
        "solids": solids,
        "shells": len(shape.Shells),
        "faces": len(shape.Faces),
        "wires": len(shape.Wires),
        "edges": len(shape.Edges),
        "vertices": len(shape.Vertexes),
    }


CONTAINER_TYPES = {"App::Part", "App::PartGroup", "App::LinkGroup", "PartDesign::Body"}
# 基准元素（原点三面三线一点）带「无限」Shape：BoundBox/Area 会爆到 1e79 量级，
# 必须排除，否则真值 bbox/面积被污染（实测 Profile HEA.FCStd）。
DATUM_TYPES = {
    "App::Line", "App::Plane", "App::Point",
    # PartDesign / Part 工作台基准（2026-12-23，三角剑吊坠 实证）：
    # PartDesign::Plane/Line 的 Shape 是 ±1e100 的无限面/线，若当作 root 会把
    # 真值 bbox 撑到 1e100（worst=1 假 MISMATCH）、并虚增 faces。它们只是造型
    # 参考，不是产品几何，与 App::Plane 同口径排除（与 src/doc-roots.ts 的
    # NON_CONSUMING_TYPES 对齐）。
    "PartDesign::Plane", "PartDesign::Line", "PartDesign::Point", "PartDesign::CoordinateSystem",
    "Part::DatumPoint", "Part::DatumPlane", "Part::DatumLine", "Part::Line", "Part::Plane",
}
# 草图：Shape 只是构造线框（零体积），不是产品几何；且它会**引用基体**
# （Screw ISO4762 实测：Sketch001.Support=Revolve），若参与 consumed 判定会
# 把实体根误杀。与旧 truth（只收有 .brp 成员者）口径一致，排除。
SKETCH_TYPES = {"Sketcher::SketchObject"}
# 纯容器：Shape 是子形状的复合体（重复表示），本身不作为根，也不消费子对象。
PURE_CONTAINER_TYPES = {"App::Part", "App::PartGroup", "App::LinkGroup"}


def pick_roots(doc):
    """根对象：代表文档最终几何的「顶层」形状。

    语义（2026-12-19 用 Screw ISO4762 / Sprocket 链轮实测校准）：
    - 纯容器（App::Part/PartGroup/LinkGroup）的 Shape 是子形状的复合体，重复
      表示，**不作为根**，也不消费子对象；
    - `PartDesign::Body` 的 Shape = 其 Tip 特征结果（链尖），**作为根**，并
      消费它 Group 内的全部特征（body.OutList）——否则累计链的中间特征会
      被逐个加总（链轮实测 1.41M vs 链尖 338,224，4.2x 虚增）；
    - 无 Body 的遗留 PartDesign 累计链：后序特征经 Base 引用前序，按引用
      消费即可只留链尖（Winch Roll-Vertical 式叠加）；`drop_cumulative_part_design`
      作为兜底；
    - Part::Fusion/Cut/Common 等布尔引用：子形状被消费（TO92 式去重）；
    - 草图、基准元素：见 SKETCH_TYPES/DATUM_TYPES 注释，既不作为根也不消费。
    """
    shape_objs = []
    for o in doc.Objects:
        t = o.TypeId
        if t in PURE_CONTAINER_TYPES or t in DATUM_TYPES or t in SKETCH_TYPES:
            continue
        try:
            sh = o.Shape
        except Exception:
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
            # PartDesign::Body / 后续 PartDesign 特征 / 布尔引用者：都算消费
            try:
                rsh = r.Shape
            except Exception:
                continue
            if rsh is not None and not rsh.isNull():
                consumed.add(o.Name)
    return [o for o in shape_objs if o.Name not in consumed]


def pick_sketch_roots(doc):
    """plan §2.6：sketch-only 文档（13/Cure/Helloworld4_/main）没有实体根，
    truth 退到 `Sketcher::SketchObject` 的 Shape（真实边线/线框）——与候选侧
    `cad.createSketch` 产物同等可判定（STEP 导出 GEOMETRIC_CURVE_SET）。"""
    out = []
    for o in doc.Objects:
        if o.TypeId not in SKETCH_TYPES:
            continue
        try:
            sh = o.Shape
        except Exception:
            continue
        if sh is None or sh.isNull():
            continue
        try:
            if len(sh.Edges) == 0 and len(sh.Vertexes) == 0:
                continue
        except Exception:
            continue
        out.append(o)
    return out


def drop_cumulative_part_design(entries):
    """遗留（无容器）PartDesign 链：后序根的体积与 bbox 包含前序根时，前序被取代。"""

    def is_pd(e):
        return e["type"].startswith("PartDesign::")

    kept = []
    for i, e in enumerate(entries):
        if not is_pd(e) or e["inv"]["volume"] is None or e["inv"]["volume"] <= 0:
            kept.append(e)
            continue
        superseded = False
        for later in entries[i + 1:]:
            if not is_pd(later) or later["inv"]["volume"] is None \
                    or later["inv"]["volume"] < e["inv"]["volume"] * (1 - 1e-6):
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


def empty_record(out_step, step_ok=False, step_err="empty document (0 objects)", *,
                 freecad_ver="unknown", source_sha=None, root_policy="open-no-recompute",
                 diagnostic=False, brp=None, roots=None):
    return {
        "ok": True,
        "contractVersion": CONTRACT_VERSION,
        "freecadVersion": freecad_ver,
        "rootPolicy": root_policy,
        "diagnostic": diagnostic,
        "sourceSha256": source_sha,
        "kind": "empty",
        "members": 0,
        "volume": None,
        "area": 0.0,
        "length": 0.0,
        "bbox": None,
        "center": None,
        "com": None,
        "solids": 0,
        "shells": 0,
        "faces": 0,
        "wires": 0,
        "edges": 0,
        "vertices": 0,
        "roots": roots or [],
        "step": {"path": out_step, "ok": step_ok, "error": step_err},
        "brp": brp,
    }


def main():
    # GOTCHA：freecadcmd 会把命令行里多余的参数当作「待处理文件」逐个尝试打开，
    # 例如 `worker.py x.FCStd out.step` 里的 out.step 会触发 `Cannot read STEP
    # file`。因此参数走环境变量（驱动直接 spawn，不经 shell，注入无歧义）。
    src = os.environ.get("FAIJS_TRUTH_SRC", "")
    out_step = os.environ.get("FAIJS_TRUTH_OUT", "")
    if not src or not out_step:
        log("__TRUTH__" + json.dumps({"ok": False, "error": "need FAIJS_TRUTH_SRC / FAIJS_TRUTH_OUT"}))
        return 2
    import FreeCAD as App

    freecad_ver = freecad_version(App)
    source_sha = sha256_file(src)
    diagnostic = os.environ.get("FAIJS_TRUTH_RECOMPUTE") == "1"
    root_policy = "open-recompute-diagnostic" if diagnostic else "open-no-recompute"
    root_dir = os.environ.get("FAIJS_TRUTH_ROOT_DIR", "").strip()
    root_rel = os.environ.get("FAIJS_TRUTH_ROOT_REL", "roots").strip() or "roots"
    if root_dir:
        os.makedirs(root_dir, exist_ok=True)
    shape_members = _xml_shape_members(src)

    doc = App.openDocument(src)
    if doc is None:
        log("__TRUTH__" + json.dumps({"ok": False, "error": "openDocument returned None"}))
        return 1
    # GOTCHA（2026-12-19，Screw ISO4762 实测）：无条件 `doc.recompute()` 会
    # 让「重载后草图解算失败」的文档退化——Pocket 从保存的 13302.8 mm³ 缩成
    # 455.1 mm³。FCStd 里保存的 Shape 就是 FreeCAD 打开时的显示口径（与库内
    # 导出 STEP/STL 同源，见长期记忆），因此默认**不做** recompute；确需强制
    # 重算的场合用 FAIJS_TRUTH_RECOMPUTE=1 显式开启（仅诊断，不进验收）。
    if diagnostic:
        try:
            doc.recompute()
        except Exception as e:  # recompute 失败不致命，继续用现有 Shape
            log(f"# recompute warning: {type(e).__name__}: {e}", flush=True)

    # plan §2.6 / §2.5：空文档（0 对象）不报错：结构标记 kind='empty'，
    # 导出空 compound STEP 供 parity 判「双方为空」。
    if len(doc.Objects) == 0:
        step_ok = False
        step_err = "empty document (0 objects)"
        try:
            Part.makeCompound([]).exportStep(out_step)
            step_ok = exists_nonempty(out_step)
            step_err = "" if step_ok else "exportStep returned but file missing/empty"
        except Exception as e:
            step_err = f"{type(e).__name__}: {e}"
        rec = empty_record(
            out_step, step_ok, step_err,
            freecad_ver=freecad_ver, source_sha=source_sha,
            root_policy=root_policy, diagnostic=diagnostic,
        )
        log("__TRUTH__" + json.dumps(rec, ensure_ascii=False))
        return 0

    roots = pick_roots(doc)
    sketch_fallback = False
    if not roots:
        roots = pick_sketch_roots(doc)
        sketch_fallback = len(roots) > 0
    has_container = any(o.TypeId in CONTAINER_TYPES for o in doc.Objects)
    obj_by_name = {o.Name: o for o in doc.Objects}
    entries = []
    for o in roots:
        inv = shape_invariants(o.Shape)
        entries.append({
            "name": o.Name,
            "type": o.TypeId,
            "inv": inv,
        })
    if not has_container:
        entries = drop_cumulative_part_design(entries)
    if not entries:
        # 有对象但没有任何可读形状（例如只含测量/标注对象）：annotation 通道，
        # 不当错误处理；几何计数全 0。
        rec = empty_record(
            out_step, False, "no root shapes (annotation-only document)",
            freecad_ver=freecad_ver, source_sha=source_sha,
            root_policy=root_policy, diagnostic=diagnostic,
        )
        rec["kind"] = "annotation"
        # annotation-only 文档没有可导出几何根：RootManifest roots 留空（保持
        # 逐根 schema 一致）；原始对象名仅作审计附注。
        rec["annotationObjects"] = [o.Name for o in doc.Objects[:32]]
        rec["roots"] = []
        log("__TRUTH__" + json.dumps(rec, ensure_ascii=False))
        return 0

    # 逐根 BRep + RootManifest（TruthContract v2；开发/CI oracle）。
    # 聚合量仍保留为兼容字段，但 v2 判定先按根配对，禁止只用总和。
    root_entries = []
    for idx, e in enumerate(entries):
        o = obj_by_name.get(e["name"])
        member = shape_members.get(e["name"])
        brp_rel = None
        brp_ok_flag = None
        brp_err = ""
        sha = None
        if o is not None:
            if root_dir:
                safe = re.sub(r"[^A-Za-z0-9_.-]", "_", o.Name) or f"root{idx}"
                fname = f"{idx:02d}-{safe}.brp"
                p = os.path.join(root_dir, fname)
                brp_ok_flag, brp_err = _export_root_brep(o.Shape, p)
                if brp_ok_flag:
                    brp_rel = f"{root_rel}/{fname}"
                    sha = sha256_file(p)
            else:
                # 未显式给 root_dir 时仍计算逐根 hash（临时文件，不进入 manifest）。
                with tempfile.TemporaryDirectory(prefix="fcstd-truth-") as td:
                    p = os.path.join(td, "root.brp")
                    ok_tmp, err_tmp = _export_root_brep(o.Shape, p)
                    if ok_tmp:
                        sha = sha256_file(p)
                    else:
                        brp_ok_flag, brp_err = ok_tmp, err_tmp
        composite = None
        t = e["type"]
        if member is None or t in PURE_CONTAINER_TYPES or "Group" in t or "Compound" in t \
                or "MultiFuse" in t or "MultiCommon" in t or "Link" in t:
            try:
                composite = _composite_info(o)
            except Exception:  # noqa: BLE001
                composite = {"memberNames": [], "multiplicity": {}, "memberTransforms": {}}
        root_entries.append({
            "name": e["name"],
            "type": e["type"],
            "sourceShapeMember": member,
            "shapeSha256": sha,
            "placement": _placement_matrix(o) if o is not None else None,
            "channel": _root_kind(e["inv"], sketch_fallback=sketch_fallback),
            "composite": composite,
            "inv": e["inv"],
            "brp": brp_rel,
            "brpOk": brp_ok_flag,
            "brpError": brp_err,
        })

    # 复合体聚合（与旧 truth 同口径：体积累加 + 质量加权质心 + 合并 bbox）。
    # 0-solid：volume=None（不可用），不再用有符号体积冒充真值。
    solids = sum(e["inv"]["solids"] for e in entries)
    vol = sum(e["inv"]["volume"] for e in entries if e["inv"]["volume"] is not None) if solids > 0 else None
    area = sum(e["inv"]["area"] for e in entries)
    length = sum(e["inv"]["length"] for e in entries)
    bb = [min(e["inv"]["bbox"][0] for e in entries),
          min(e["inv"]["bbox"][1] for e in entries),
          min(e["inv"]["bbox"][2] for e in entries),
          max(e["inv"]["bbox"][3] for e in entries),
          max(e["inv"]["bbox"][4] for e in entries),
          max(e["inv"]["bbox"][5] for e in entries)]
    center = [(bb[0] + bb[3]) / 2, (bb[1] + bb[4]) / 2, (bb[2] + bb[5]) / 2]
    if vol is not None and vol > 1e-12:
        com = [sum((e["inv"]["com"][k] or 0.0) * (e["inv"]["volume"] or 0.0) for e in entries) / vol for k in range(3)]
    else:
        com = center
    faces = sum(e["inv"]["faces"] for e in entries)
    wires = sum(e["inv"]["wires"] for e in entries)
    edges = sum(e["inv"]["edges"] for e in entries)
    vertices = sum(e["inv"]["vertices"] for e in entries)
    shells = sum(e["inv"]["shells"] for e in entries)

    # 产物类别（与转换侧 product-viability 的 ModelKind 同语义）：
    # solids>0 ⇒ solid；纯草图根 ⇒ sketch2d；有面/壳/线框 ⇒ surface；
    # 只有边/点 ⇒ annotation（参考线/轴）。
    if solids > 0:
        kind = "solid"
    elif sketch_fallback:
        kind = "sketch2d"
    elif faces > 0 or shells > 0 or wires > 0:
        kind = "surface"
    elif edges > 0 or vertices > 0:
        kind = "annotation"
    else:
        kind = "empty"

    # STEP 导出（根形状；容器不参与）。
    # GOTCHA：`Import.export(list, path)` 只接受**文档对象**列表，传裸 Shape
    # 会「静默成功但不落盘」（实测 ok 但文件不存在）。改用 Shape.exportStep。
    root_shapes = [o.Shape for o in roots if o.Name in {e["name"] for e in entries}]
    try:
        comp = root_shapes[0] if len(root_shapes) == 1 else Part.makeCompound(root_shapes)
        comp.exportStep(out_step)
        step_ok = exists_nonempty(out_step)
        step_err = "" if step_ok else "exportStep returned but file missing/empty"
    except Exception as e:
        step_ok = False
        step_err = f"{type(e).__name__}: {e}"

    # 可选：同一根形状另存 BREP（OCCT 原生格式，roundtrip 逐位一致）。
    # 背景（2026-12-23，055 Body005 实测）：FreeCAD 的 `Shape.exportStep` 对
    # 含 B-spline/挤出面的实体**不是恒等变换**——同一 solid 体积 6457.696589 →
    # 回读 6460.944943（+3.248 mm³，相对 5.0e-4），而 faces/edges/verts 计数
    # 全部不变（212/562/361）；同形 exportBrep→回读则逐位不变。也就是说
    # 「真值 STEP」本身会引入转换期不存在的几何偏差，用它当基准会把正确的
    # 转换器判成 NEAR/MISMATCH。需要严格裁决时用 FAIJS_TRUTH_BRP_OUT 落一份
    # BREP 真值，判定走 parity-judge-fc.py 的 FAIJS_TRUTH_BRP。
    out_brp = os.environ.get("FAIJS_TRUTH_BRP_OUT", "").strip()
    brp_ok = None
    brp_err = ""
    if out_brp:
        try:
            comp.exportBrep(out_brp)
            brp_ok = exists_nonempty(out_brp)
            brp_err = "" if brp_ok else "exportBrep returned but file missing/empty"
        except Exception as e:  # noqa: BLE001
            brp_ok = False
            brp_err = f"{type(e).__name__}: {e}"

    rec = {
        "ok": True,
        "contractVersion": CONTRACT_VERSION,
        "judgeVersion": JUDGE_VERSION,
        "freecadVersion": freecad_ver,
        "rootPolicy": root_policy,
        "diagnostic": diagnostic,
        "sourceSha256": source_sha,
        "kind": kind,
        "members": len(entries),
        "volume": vol,
        "area": area,
        "length": length,
        "bbox": bb,
        "center": center,
        "com": com,
        "solids": solids,
        "shells": shells,
        "faces": faces,
        "wires": wires,
        "edges": edges,
        "vertices": vertices,
        "roots": root_entries,
        "step": {"path": out_step, "ok": step_ok, "error": step_err},
        "brp": ({"path": out_brp, "ok": brp_ok, "error": brp_err} if out_brp else None),
    }
    log("__TRUTH__" + json.dumps(rec, ensure_ascii=False))
    return 0


# GOTCHA：freecadcmd 直接执行脚本时 `__name__` 是**文件名主干**（实测
# `fcstd-truth-worker`），不是 `__main__`；`if __name__ == "__main__"` 永远不会
# 触发。本文件是独立 worker、从不被 import，因此无条件调用 main()。
# 任何未捕获异常也必须落成一条 ok:false 记录——驱动按记录计数，不能静默丢行。
try:
    sys.exit(main())
except Exception as e:  # noqa: BLE001
    import traceback
    traceback.print_exc()
    log("__TRUTH__" + json.dumps({"ok": False, "error": f"{type(e).__name__}: {e}"}))
    sys.exit(1)
