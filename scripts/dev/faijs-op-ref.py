"""faijs computed op 的 FreeCAD Python 参考实现框架（开发期，仅供 freecadcmd 运行）。

用途（方案 v6 §5.3-8）：给 plan.ts `REGISTERED_COMPUTED_CALLEES` 中的每个 computed op
提供一份用 FreeCAD 自带 API / OCC.Core 按 op 语义计算的参考结果，dev 测试用几何不变量
（体积/表面积/bbox/质心）与 faijs JS 内核结果对拍。转换运行时绝不引用本文件。

用法：
    freecadcmd scripts/dev/faijs-op-ref.py          # 自检全部已实现参考宏（默认）
    freecadcmd scripts/dev/faijs-op-ref.py --check  # 同上
（freecadcmd 会拦截 --list 之类未知选项，参考宏清单见 REF_OPS 或 --list 直接跑 python）
"""
import json
import math
import os
import sys

import FreeCAD
import Part

try:
    from OCC.Core.ShapeUpgrade import ShapeUpgrade_UnifySameDomain  # noqa: F401
    HAS_OCC = True
except Exception:  # noqa: BLE001
    HAS_OCC = False


def _shape_arg(args, key, default):
    if isinstance(args, dict):
        return args.get(key, default)
    return default


def ref_copy(shape, args=None):
    """独立副本（与源无链接）。"""
    return shape.copy()


def ref_reverseShape(shape, args=None):
    """方向翻转。"""
    res = shape.reversed()
    return res if res is not None else shape.copy()


def ref_unifySameDomain(shape, args=None):
    """合并共面/共线冗余细分。"""
    return shape.removeSplitter()


def ref_edge(shape, args=None):
    """两点连线。"""
    a = (args or {})["v1"]
    b = (args or {})["v2"]
    return Part.makeLine(FreeCAD.Vector(a[0], a[1], a[2]), FreeCAD.Vector(b[0], b[1], b[2]))


def ref_circleArc(shape, args=None):
    """圆心+法向+半径+起止角（弧度，绕法向 CCW）→ 圆弧。"""
    a = args or {}
    c = a["center"]
    n = a["normal"]
    circle = Part.Circle(FreeCAD.Vector(c[0], c[1], c[2]), FreeCAD.Vector(n[0], n[1], n[2]), a["radius"])
    return Part.ArcOfCircle(circle, a["start"], a["end"]).toShape()


def ref_ellipseEdge(shape, args=None):
    """整椭圆边（中心 + 法向 + 长短半轴）。"""
    a = args or {}
    c = a["center"]
    n = a["normal"]
    el = Part.Ellipse(FreeCAD.Vector(c[0], c[1], c[2]), a["major"], a["minor"])
    if abs(n[0]) + abs(n[1]) < 1e-12 and n[2] < 0:
        # 法向 -Z：绕 X 翻 180°
        el = el.copy()
        el.rotate(FreeCAD.Vector(c[0], c[1], c[2]), FreeCAD.Vector(1, 0, 0), 180)
    return Part.Edge(el)


def ref_ellipseArc(shape, args=None):
    """椭圆弧（中心 + 法向 + 长短半轴 + 起止参数角弧度）。"""
    a = args or {}
    c = a["center"]
    el = Part.Ellipse(FreeCAD.Vector(c[0], c[1], c[2]), a["major"], a["minor"])
    return Part.ArcOfEllipse(el, a["start"], a["end"]).toShape()


def ref_tangentArc(shape, args=None):
    """起点+切向+终点圆弧：解圆心与中点后走三点弧 Part.Arc。"""
    import math
    a = args or {}
    s = a["start"]; t = a["tangent"]; e = a["end"]
    d = [e[i] - s[i] for i in range(3)]
    chord = math.sqrt(sum(x * x for x in d))
    tl = math.sqrt(sum(x * x for x in t))
    t = [x / tl for x in t]
    along = sum(d[i] * t[i] for i in range(3))
    perp = [d[i] - along * t[i] for i in range(3)]
    pl = math.sqrt(sum(x * x for x in perp))
    h = [x / pl for x in perp]
    x = (chord * chord) / (2 * pl)
    c = [s[i] + x * h[i] for i in range(3)]
    rv = [s[i] - c[i] for i in range(3)]
    ev = [e[i] - c[i] for i in range(3)]
    # 轴 = 径向 × 切向
    ax = [rv[1] * t[2] - rv[2] * t[1], rv[2] * t[0] - rv[0] * t[2], rv[0] * t[1] - rv[1] * t[0]]
    axl = math.sqrt(sum(v * v for v in ax))
    ax = [v / axl for v in ax]
    rlen = math.sqrt(sum(v * v for v in rv))
    cosv = sum(rv[i] * ev[i] for i in range(3)) / (rlen * rlen)
    # sin = (rv × ev) · ax / r²
    cr = [rv[1] * ev[2] - rv[2] * ev[1], rv[2] * ev[0] - rv[0] * ev[2], rv[0] * ev[1] - rv[1] * ev[0]]
    sinv = sum(cr[i] * ax[i] for i in range(3)) / (rlen * rlen)
    phi = math.atan2(sinv, cosv)
    if phi <= 0:
        phi += 2 * math.pi
    # Rodrigues 旋转 rv 半角得中点
    half = phi / 2
    dotv = sum(ax[i] * rv[i] for i in range(3))
    cross = [ax[1] * rv[2] - ax[2] * rv[1], ax[2] * rv[0] - ax[0] * rv[2], ax[0] * rv[1] - ax[1] * rv[0]]
    mid = [c[i] + rv[i] * math.cos(half) + cross[i] * math.sin(half) + ax[i] * dotv * (1 - math.cos(half)) for i in range(3)]
    return Part.Arc(
        FreeCAD.Vector(s[0], s[1], s[2]),
        FreeCAD.Vector(mid[0], mid[1], mid[2]),
        FreeCAD.Vector(e[0], e[1], e[2]),
    ).toShape()


def ref_approximateCurve(shape, args=None):
    """点集逼近（Part.BSplineCurve.approximate 默认参数）。"""
    a = args or {}
    pts = [FreeCAD.Vector(p[0], p[1], p[2]) for p in a["points"]]
    c = Part.BSplineCurve()
    c.approximate(pts)
    return c.toShape()


def ref_interpolateCurve(shape, args=None):
    """带端点切向的插值（Part.BSplineCurve.interpolate，对应 cad.interpolateCurve 的 startTangent/endTangent 选项）。"""
    a = args or {}
    pts = [FreeCAD.Vector(p[0], p[1], p[2]) for p in a["points"]]
    st = a["startTangent"]; et = a["endTangent"]
    c = Part.BSplineCurve()
    c.interpolate(pts, False, 1e-6, FreeCAD.Vector(st[0], st[1], st[2]), FreeCAD.Vector(et[0], et[1], et[2]))
    return c.toShape()


def ref_sectionByPlane(shape, args=None):
    """无限平面截实体 → 交线（大平面面与 shape.section）。"""
    a = args or {}
    p = a["point"]; n = a["normal"]
    plane = Part.Plane(FreeCAD.Vector(p[0], p[1], p[2]), FreeCAD.Vector(n[0], n[1], n[2])).toShape(-1000, 1000, -1000, 1000)
    return shape.section(plane)


def ref_split(shape, args=None):
    """按工具形状切割：输入 [base, tool...]；工具内/外两片用 common + cut 组复合体。"""
    items = shape if isinstance(shape, list) else [shape]
    base = items[0]
    pieces = []
    for tool in items[1:]:
        pieces.append(base.common(tool))
        pieces.append(base.cut(tool))
    if not pieces:
        return base
    return Part.makeCompound(pieces)


def ref_thicken(shape, args=None):
    """加厚面：FreeCAD Part::Offset（Fill=True，Value=厚度）。"""
    a = args or {}
    thickness = float(a.get("thickness", 2))
    doc = FreeCAD.newDocument("ref_thicken")
    try:
        base = doc.addObject("Part::Feature", "Base")
        base.Shape = shape.copy()
        off = doc.addObject("Part::Offset", "Off")
        off.Source = base
        off.Value = thickness
        off.Mode = 0
        off.Join = 0
        off.Fill = True
        off.Intersection = False
        off.SelfIntersection = False
        doc.recompute()
        return off.Shape.copy()
    finally:
        FreeCAD.closeDocument(doc.Name)


def ref_screw(shape, args=None):
    """螺丝（无螺纹、无头）：FreeCAD Part.makeCylinder 居中圆柱。"""
    a = args or {}
    spec = a.get("spec", "M6")
    length = float(a.get("length", 20))
    dia = float(a.get("diameter", 6.0 if spec == "M6" else 6.0))
    return Part.makeCylinder(dia / 2.0, length, FreeCAD.Vector(0, 0, -length / 2.0))


def ref_dxfExtrude(shape, args=None):
    """DXF 挤出：FreeCAD importDXF 读入 → 闭合 wire 建面 → 缩放到 targetLongSide → 挤出 depth → 居中、Z 底 0。"""
    import tempfile

    a = args or {}
    dxf = a.get("dxf", "")
    depth = float(a.get("depth", 5))
    target = float(a.get("targetLongSide", 20))
    fd, path = tempfile.mkstemp(suffix=".dxf")
    os.close(fd)
    doc = FreeCAD.newDocument("ref_dxfExtrude")
    try:
        with open(path, "w", encoding="utf-8") as f:
            f.write(dxf)
        import importDXF

        importDXF.insert(path, doc.Name)
        cands = [
            o.Shape.copy()
            for o in doc.Objects
            if hasattr(o, "Shape") and o.Shape is not None and len(o.Shape.Edges) > 0
        ]
        if not cands:
            raise RuntimeError("importDXF produced no shapes")
        base_shape = cands[0]
        if base_shape.ShapeType == "Wire":
            base_shape = Part.Face(base_shape)
        elif base_shape.ShapeType != "Face":
            base_shape = Part.Face(base_shape.Wires[0])
        bb = base_shape.BoundBox
        long_side = max(bb.XLength, bb.YLength)
        scale = target / long_side if long_side > 0 else 1.0
        if abs(scale - 1.0) > 1e-12:
            m = FreeCAD.Matrix()
            m.scale(scale, scale, 1.0)
            base_shape = base_shape.transformGeometry(m)
        base = doc.addObject("Part::Feature", "Base")
        base.Shape = base_shape
        ex = doc.addObject("Part::Extrusion", "Ex")
        ex.Base = base
        ex.Solid = True
        ex.LengthFwd = abs(depth)
        ex.LengthRev = 0.0
        if depth < 0:
            ex.LengthFwd, ex.LengthRev = 0.0, abs(depth)
        doc.recompute()
        res = ex.Shape.copy()
        bb = res.BoundBox
        res.translate(FreeCAD.Vector(
            -(bb.XMin + bb.XMax) / 2.0,
            -(bb.YMin + bb.YMax) / 2.0,
            -bb.ZMin,
        ))
        return res
    finally:
        FreeCAD.closeDocument(doc.Name)
        try:
            os.remove(path)
        except OSError:
            pass


def ref_svgExtrude(shape, args=None):
    """SVG 挤出：FreeCAD importSVG 读入 → 缩放到 targetLongSide → 挤出 depth → XY 居中、Z 底 0。"""
    import tempfile

    a = args or {}
    svg = a.get("svg", "")
    depth = float(a.get("depth", 3))
    target = float(a.get("targetLongSide", 20))
    fd, path = tempfile.mkstemp(suffix=".svg")
    os.close(fd)
    doc = FreeCAD.newDocument("ref_svgExtrude")
    try:
        with open(path, "w", encoding="utf-8") as f:
            f.write(svg)
        import importSVG

        importSVG.insert(path, doc.Name)
        shapes = [o.Shape.copy() for o in doc.Objects if hasattr(o, "Shape") and o.Shape and len(o.Shape.Faces) > 0]
        base_shape = shapes[0] if len(shapes) == 1 else Part.makeCompound(shapes)
        bb = base_shape.BoundBox
        long_side = max(bb.XLength, bb.YLength)
        scale = target / long_side if long_side > 0 else 1.0
        if abs(scale - 1.0) > 1e-12:
            m = FreeCAD.Matrix()
            m.scale(scale, scale, 1.0)
            base_shape = base_shape.transformGeometry(m)
        base = doc.addObject("Part::Feature", "Base")
        base.Shape = base_shape
        ex = doc.addObject("Part::Extrusion", "Ex")
        ex.Base = base
        ex.Solid = True
        ex.LengthFwd = abs(depth)
        ex.LengthRev = 0.0
        if depth < 0:
            ex.LengthFwd, ex.LengthRev = 0.0, abs(depth)
        doc.recompute()
        res = ex.Shape.copy()
        bb = res.BoundBox
        res.translate(FreeCAD.Vector(
            -(bb.XMin + bb.XMax) / 2.0,
            -(bb.YMin + bb.YMax) / 2.0,
            -bb.ZMin,
        ))
        return res
    finally:
        FreeCAD.closeDocument(doc.Name)
        try:
            os.remove(path)
        except OSError:
            pass


def _font_candidates():
    """候选字体文件（与 src/to-fcstd/rehearse.ts resolveDefaultFontPath 同序）。

    参考宏必须用**实际存在**的字体：缺字体时 OCC Font_FontMgr 找不到字形，
    ShapeString 返回空形状、挤出报 `Cannot extrude empty shape`（CI 上曾因此整份自检失败）。
    """
    import glob

    here = os.path.dirname(os.path.abspath(__file__))
    repo_root = os.path.dirname(os.path.dirname(here))
    cands = [
        os.environ.get("FAIJS_DEFAULT_FONT") or "",
        os.path.join(repo_root, "node_modules", "@faicad", "faijs", "dist", "assets", "fonts", "OpenSans-Regular.ttf"),
        os.path.join(repo_root, "node_modules", "@faicad", "faijs", "assets", "fonts", "OpenSans-Regular.ttf"),
        os.path.join(os.getcwd(), "..", "faijs", "packages", "core", "src", "assets", "fonts", "OpenSans-Regular.ttf"),
        r"C:\Windows\Fonts\arial.ttf",
        r"C:\Windows\Fonts\segoeui.ttf",
        "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
        "/System/Library/Fonts/Supplemental/Arial.ttf",
        "/Library/Fonts/Arial.ttf",
    ]
    # conda / 其它前缀下的 fonts 目录、以及任意系统字体目录里的第一个 TTF（排序保证确定性）
    prefixes = [os.environ.get("CONDA_PREFIX") or "", os.environ.get("MAMBA_ROOT_PREFIX") or ""]
    try:
        prefixes.append(FreeCAD.getResourceDir())
    except Exception:  # noqa: BLE001
        pass
    for p in prefixes:
        if not p:
            continue
        for pat in (os.path.join(p, "share", "fonts", "**", "*.ttf"), os.path.join(p, "**", "OpenSans*.ttf")):
            cands.extend(sorted(glob.glob(pat, recursive=True)))
    cands.extend(sorted(glob.glob("/usr/share/fonts/**/*.ttf", recursive=True)))
    return cands


def _resolve_font(explicit):
    """找到第一个存在的字体文件；都没有则抛错（带搜索清单，便于定位环境问题）。"""
    cands = ([explicit] if explicit else []) + _font_candidates()
    seen = set()
    missing = []
    for p in cands:
        if not p or p in seen:
            continue
        seen.add(p)
        if os.path.isfile(p):
            return p
        missing.append(p)
    raise RuntimeError("font not found; searched: %s" % "; ".join(missing))


def ref_text(shape, args=None):
    """文字实体：FreeCAD Draft.make_shapestring + Part::Extrusion（同默认字体），按 faijs 口径居中。"""
    import Draft

    a = args or {}
    font = _resolve_font(a.get("font"))
    text = a.get("text", "X")
    size = float(a.get("size", 10))
    depth = float(a.get("depth", 2))
    doc = FreeCAD.newDocument("ref_text")
    try:
        # faijs 的 size 是 em 字号；Draft.make_shapestring 的 Size 是字形大写字高
        # （OpenSans-Regular capHeight/unitsPerEm = 1462/2048 = 0.7138671875）
        ss = Draft.make_shapestring(text, font, size * 0.7138671875)
        ex = doc.addObject("Part::Extrusion", "Ex")
        ex.Base = ss
        ex.Solid = True
        ex.LengthFwd = abs(depth) / 2.0
        ex.LengthRev = abs(depth) / 2.0
        if depth < 0:
            ex.LengthFwd, ex.LengthRev = ex.LengthRev, ex.LengthFwd
        doc.recompute()
        res = ex.Shape.copy()
        bb = res.BoundBox
        cx = (bb.XMin + bb.XMax) / 2.0
        cz = (bb.ZMin + bb.ZMax) / 2.0
        res.translate(FreeCAD.Vector(-cx, -bb.YMin, -cz))
        return res
    finally:
        FreeCAD.closeDocument(doc.Name)


def ref_drill(shape, args=None):
    """钻孔：FreeCAD 圆柱布尔差集（直径 / 深度 / 起点 / 方向）。"""
    a = args or {}
    d = a.get("direction", [0, 0, -1])
    pos = a.get("position", [0, 0, 0])
    depth = float(a.get("depth", 20))
    r = float(a["diameter"]) / 2.0
    cyl = Part.makeCylinder(
        r, depth,
        FreeCAD.Vector(pos[0], pos[1], pos[2]),
        FreeCAD.Vector(d[0], d[1], d[2]),
    )
    return shape.cut(cyl)


def ref_sweepRaw(shape, args=None):
    """内核扫掠：FreeCAD Part.BRepOffsetAPI.MakePipeShell（截面 wire 沿脊柱 wire 扫成实体）。"""
    a = args or {}
    items = shape if isinstance(shape, list) else [shape]
    profile, spine = items[0], items[1]
    sec = profile if profile.ShapeType == "Wire" else profile.Wires[0]
    sp = spine if spine.ShapeType == "Wire" else Part.Wire([spine])
    ps = Part.BRepOffsetAPI.MakePipeShell(sp)
    if a.get("orientation") == "frenet":
        ps.setFrenetMode(True)
    ps.add(sec, False, False)
    ps.build()
    ps.makeSolid()
    return ps.shape()


def ref_loftAdvanced(shape, args=None):
    """完整放样：FreeCAD Part.makeLoft(sections, solid=True, ruled=ruled)。"""
    a = args or {}
    items = shape if isinstance(shape, list) else [shape]
    wires = []
    for s in items:
        if s.ShapeType == "Face":
            wires.append(s.Wires[0])
        elif s.ShapeType == "Wire":
            wires.append(s)
        else:
            wires.append(s.Wires[0] if len(s.Wires) else s.OuterWire)
    return Part.makeLoft(wires, True, bool(a.get("ruled", True)))


def ref_draftPrism(shape, args=None):
    """拔模棱柱：FreeCAD Part::Extrusion（Dir + LengthFwd + TaperAngle + Solid）。"""
    a = args or {}
    d = a.get("direction", [0, 0, 10])
    length = math.sqrt(d[0] ** 2 + d[1] ** 2 + d[2] ** 2)
    doc = FreeCAD.newDocument("ref_draftPrism")
    try:
        base = doc.addObject("Part::Feature", "Base")
        base.Shape = shape.copy()
        ex = doc.addObject("Part::Extrusion", "Ex")
        ex.Base = base
        ex.Solid = True
        ex.DirMode = "Custom"
        ex.Dir = FreeCAD.Vector(d[0], d[1], d[2])
        ex.LengthFwd = length
        # faijs/MakeDPrism 正角为收口（顶面内缩）；Part::Extrusion 正角为张开 → 取负号
        ex.TaperAngle = -math.degrees(float(a.get("angleRad", 0.08726646259971647)))
        ex.TaperAngleRev = ex.TaperAngle
        doc.recompute()
        return ex.Shape.copy()
    finally:
        FreeCAD.closeDocument(doc.Name)


def ref_draft(shape, args=None):
    """拔模：FreeCAD PartDesign::Draft（单中性面 + 单面拔模）。"""
    a = args or {}
    doc = FreeCAD.newDocument("ref_draft")
    try:
        base = doc.addObject("Part::Feature", "Base")
        base.Shape = shape.copy()
        pt = a.get("neutralPoint", [0, 0, 0])
        nl = a.get("neutralNormal", [0, 0, 1])
        plane = doc.addObject("Part::Feature", "Plane")
        plane.Shape = Part.Plane(
            FreeCAD.Vector(pt[0], pt[1], pt[2]),
            FreeCAD.Vector(nl[0], nl[1], nl[2]),
        ).toShape(-1000, 1000, -1000, 1000)
        body = doc.addObject("PartDesign::Body", "Body")
        body.BaseFeature = base
        draft = doc.addObject("PartDesign::Draft", "Draft")
        body.addObject(draft)
        face_idx = int(a.get("face", 1))
        draft.Base = (base, ["Face%d" % (face_idx + 1)])
        draft.Angle = math.degrees(float(a.get("angleRad", 0.05)))
        draft.NeutralPlane = (plane, ["Face1"])
        doc.recompute()
        return draft.Shape.copy()
    finally:
        FreeCAD.closeDocument(doc.Name)


def ref_defeature(shape, args=None):
    """按面索引移除特征面并填补（FreeCAD Shape.defeaturing）。"""
    idx = (args or {}).get("face", 1)
    return shape.defeaturing([shape.Faces[int(idx)]])


def ref_interpolateSurface(shape, args=None):
    """控制点阵 → B 样条曲面（FreeCAD BSplineSurface，度 1 退化网格线性插值）。"""
    a = args or {}
    pts = a["points"]
    rows = int(a["rows"])
    cols = int(a["cols"])
    poles = []
    for r in range(rows):
        row = []
        for c in range(cols):
            p = pts[r * cols + c]
            row.append(FreeCAD.Vector(p[0], p[1], p[2]))
        poles.append(row)
    knots_r = [i / (rows - 1) for i in range(rows)]
    knots_c = [i / (cols - 1) for i in range(cols)]
    surf = Part.BSplineSurface()
    surf.buildFromPolesMultsKnots(
        poles, [2] * rows, [2] * cols, knots_r, knots_c, False, False, 1, 1
    )
    return surf.toShape()


def _as_faces(shape):
    items = shape if isinstance(shape, list) else [shape]
    faces = []
    for s in items:
        if s.ShapeType == "Face":
            faces.append(s)
        else:
            faces.extend(s.Faces)
    return faces


def ref_solidFromFaces(shape, args=None):
    """面集 → 壳 → 实体。"""
    return Part.makeSolid(Part.makeShell(_as_faces(shape)))


def ref_sew(shape, args=None):
    """缝合面集为壳。"""
    return Part.makeShell(_as_faces(shape))


def ref_sewAndSolidify(shape, args=None):
    return Part.makeSolid(Part.makeShell(_as_faces(shape)))


def ref_halfSpace(shape, args=None):
    """有限包围盒近似（方案 §4.5：对当次 bbox 有效，不是无限半空间）。"""
    bb = shape.BoundBox
    m = 1.0
    return Part.makeBox(bb.XLength + 2 * m, bb.YLength + 2 * m, bb.ZLength + 2 * m,
                        FreeCAD.Vector(bb.XMin - m, bb.YMin - m, bb.ZMin - m))


def ref_wireFromEdges(shape, args=None):
    """边列表 → wire（顺序敏感）。"""
    items = shape if isinstance(shape, list) else [shape]
    edges = []
    for s in items:
        if s.ShapeType == "Edge":
            edges.append(s)
        else:
            edges.extend(s.Edges)
    return Part.Wire(edges)


def ref_faceFromWire(shape, args=None):
    """闭合平面 wire → face。"""
    sh = shape if not isinstance(shape, list) else shape[0]
    wire = sh if sh.ShapeType == "Wire" else (sh.Wires[0] if len(sh.Wires) > 0 else sh)
    return Part.Face(wire)


def ref_removeHolesFromFace(shape, args=None):
    """去孔：FreeCAD Face.removeInternalWires（外环重建）。"""
    sh = shape if not isinstance(shape, list) else shape[0]
    face = sh if sh.ShapeType == "Face" else sh.Faces[0]
    try:
        res = face.removeInternalWires()
        if res is not None and not res.isNull():
            return res
    except Exception:  # noqa: BLE001
        pass
    return Part.Face(face.Wires[0])


REF_OPS = {
    "copy": (ref_copy, {}),
    "reverseShape": (ref_reverseShape, {}),
    "unifySameDomain": (ref_unifySameDomain, {}),
    "solidFromFaces": (ref_solidFromFaces, {}),
    "sew": (ref_sew, {}),
    "sewAndSolidify": (ref_sewAndSolidify, {}),
    "halfSpace": (ref_halfSpace, {}),
    "wireFromEdges": (ref_wireFromEdges, {}),
    "faceFromWire": (ref_faceFromWire, {}),
    "removeHolesFromFace": (ref_removeHolesFromFace, {}),
    "edge": (ref_edge, {}),
    "circleArc": (ref_circleArc, {}),
    "ellipseEdge": (ref_ellipseEdge, {}),
    "ellipseArc": (ref_ellipseArc, {}),
    "tangentArc": (ref_tangentArc, {}),
    "approximateCurve": (ref_approximateCurve, {}),
    "interpolateCurve": (ref_interpolateCurve, {}),
    "sectionByPlane": (ref_sectionByPlane, {}),
    "split": (ref_split, {}),
    "interpolateSurface": (ref_interpolateSurface, {}),
    "defeature": (ref_defeature, {}),
    "draft": (ref_draft, {}),
    "draftPrism": (ref_draftPrism, {}),
    "loftAdvanced": (ref_loftAdvanced, {}),
    "sweepRaw": (ref_sweepRaw, {}),
    "fai_drill": (ref_drill, {}),
    "fai_drill_tapper": (ref_drill, {}),
    "text": (ref_text, {}),
    "svgExtrude": (ref_svgExtrude, {}),
    "dxfExtrude": (ref_dxfExtrude, {}),
    "screw": (ref_screw, {}),
    "thicken": (ref_thicken, {}),
}


def _metrics(shape):
    """几何不变量：体积（绝对值）/表面积/bbox/质心。"""
    bb = shape.BoundBox
    try:
        com = shape.CenterOfMass
        centroid = [com.x, com.y, com.z]
    except Exception:  # noqa: BLE001
        centroid = [0.0, 0.0, 0.0]
    return {
        "volume": abs(float(getattr(shape, "Volume", 0.0))),
        "area": float(getattr(shape, "Area", 0.0)),
        "length": float(getattr(shape, "Length", 0.0)),
        "bbox": [bb.XMin, bb.YMin, bb.ZMin, bb.XMax, bb.YMax, bb.ZMax],
        "centroid": centroid,
    }


def _run_job(job_path):
    """按 JSON 作业逐项执行参考宏或 __measure，输出一行 REF_JOB_JSON。"""
    with open(job_path, "r", encoding="utf-8") as fh:
        job = json.load(fh)
    results = []
    for item in job:
        op = item["op"]
        paths = item.get("inputs") or ([item["input"]] if item.get("input") else [])
        shapes = []
        for p in paths:
            sh = Part.Shape()
            sh.importBrep(p)
            shapes.append(sh)
        if op == "__measure":
            res = shapes[0]
        else:
            if op not in REF_OPS:
                raise RuntimeError("unknown ref op: %s" % op)
            fn, _ = REF_OPS[op]
            args = item.get("args") or {}
            if len(shapes) == 0:
                res = fn(None, args)
            elif len(shapes) == 1:
                res = fn(shapes[0], args)
            else:
                res = fn(shapes, args)
        if res is None or res.isNull():
            raise RuntimeError("null result for %s" % op)
        m = _metrics(res)
        m["op"] = op
        results.append(m)
    print("REF_JOB_JSON:" + json.dumps(results))


def main():
    job_path = os.environ.get("FAIJS_OP_REF_JOB")
    if job_path:
        _run_job(job_path)
        return
    # freecadcmd 会往 sys.argv 塞自己的参数，默认直接跑自检。
    box = Part.makeBox(10, 10, 10)
    for name in sorted(REF_OPS):
        fn, args = REF_OPS[name]
        try:
            if name == "wireFromEdges":
                e1 = Part.makeLine(FreeCAD.Vector(0, 0, 0), FreeCAD.Vector(10, 0, 0))
                e2 = Part.makeLine(FreeCAD.Vector(10, 0, 0), FreeCAD.Vector(10, 10, 0))
                res = fn([e1, e2], args)
            elif name == "edge":
                res = fn(None, {"v1": [0, 0, 0], "v2": [10, 0, 0]})
            elif name == "circleArc":
                res = fn(None, {"center": [0, 0, 0], "normal": [0, 0, 1], "radius": 5, "start": 0, "end": 1.5707963267948966})
            elif name == "ellipseEdge":
                res = fn(None, {"center": [0, 0, 0], "normal": [0, 0, 1], "major": 10, "minor": 5})
            elif name == "ellipseArc":
                res = fn(None, {"center": [0, 0, 0], "normal": [0, 0, 1], "major": 10, "minor": 5, "start": 0, "end": 1.5707963267948966})
            elif name == "tangentArc":
                res = fn(None, {"start": [0, 0, 0], "tangent": [0, 1, 0], "end": [10, 10, 0]})
            elif name == "approximateCurve":
                res = fn(None, {"points": [[0, 0, 0], [5, 5, 0], [10, 0, 0], [15, -5, 0]]})
            elif name == "interpolateCurve":
                res = fn(None, {"points": [[0, 0, 0], [5, 5, 0], [10, 0, 0]], "startTangent": [1, 1, 0], "endTangent": [1, -1, 0]})
            elif name == "sectionByPlane":
                res = fn(box, {"point": [0, 0, 5], "normal": [0, 0, 1]})
            elif name == "split":
                res = fn([box, Part.makeBox(10, 10, 10, FreeCAD.Vector(5, 0, 0))], {})
            elif name == "interpolateSurface":
                res = fn(None, {
                    "points": [[-5, -5, 0], [5, -5, 0], [-5, 5, 0], [5, 5, 0]],
                    "rows": 2,
                    "cols": 2,
                })
            elif name == "defeature":
                res = fn(box, {"face": 1})
            elif name == "draft":
                res = fn(Part.makeBox(20, 20, 10), {
                    "face": 1,
                    "angleRad": math.radians(3.0),
                    "neutralPoint": [0, 0, 0],
                    "neutralNormal": [0, 0, 1],
                })
            elif name == "draftPrism":
                w = Part.makePolygon([
                    FreeCAD.Vector(0, 0, 0), FreeCAD.Vector(10, 0, 0),
                    FreeCAD.Vector(10, 10, 0), FreeCAD.Vector(0, 10, 0),
                    FreeCAD.Vector(0, 0, 0),
                ])
                res = fn(Part.Face(w), {
                    "direction": [0, 0, 10],
                    "angleRad": math.radians(5.0),
                })
            elif name == "loftAdvanced":
                def sq(half, z):
                    return Part.makePolygon([
                        FreeCAD.Vector(-half, -half, z), FreeCAD.Vector(half, -half, z),
                        FreeCAD.Vector(half, half, z), FreeCAD.Vector(-half, half, z),
                        FreeCAD.Vector(-half, -half, z),
                    ])
                res = fn([Part.Face(sq(5, 0)), Part.Face(sq(3, 20))], {"ruled": True})
            elif name == "sweepRaw":
                sqp = Part.makePolygon([
                    FreeCAD.Vector(-4, -4, 0), FreeCAD.Vector(4, -4, 0),
                    FreeCAD.Vector(4, 4, 0), FreeCAD.Vector(-4, 4, 0),
                    FreeCAD.Vector(-4, -4, 0),
                ])
                sp = Part.Wire([Part.makeLine(FreeCAD.Vector(0, 0, 0), FreeCAD.Vector(0, 0, 50))])
                res = fn([Part.Face(Part.Wire(sqp)), sp], {})
            elif name in ("fai_drill", "fai_drill_tapper"):
                res = fn(Part.makeBox(40, 40, 20, FreeCAD.Vector(-20, -20, -10)), {
                    "diameter": 2.5,
                    "depth": 20,
                    "position": [0, 0, 10],
                    "direction": [0, 0, -1],
                })
            elif name == "text":
                res = fn(None, {"text": "X", "size": 10, "depth": 2})
            elif name == "svgExtrude":
                res = fn(None, {
                    "svg": '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="10"><rect x="0" y="0" width="20" height="10"/></svg>',
                    "depth": 3,
                    "targetLongSide": 20,
                })
            elif name == "dxfExtrude":
                res = fn(None, {
                    "dxf": "\n".join([
                        "0", "SECTION", "2", "ENTITIES",
                        "0", "LWPOLYLINE", "8", "P", "90", "4", "70", "1",
                        "10", "0", "20", "0",
                        "10", "10", "20", "0",
                        "10", "10", "20", "10",
                        "10", "0", "20", "10",
                        "0", "ENDSEC", "0", "EOF",
                    ]),
                    "depth": 5,
                    "targetLongSide": 20,
                })
            elif name == "screw":
                res = fn(None, {"spec": "M6", "length": 20, "diameter": 6})
            elif name == "thicken":
                w = Part.makePolygon([
                    FreeCAD.Vector(0, 0, 0), FreeCAD.Vector(20, 0, 0),
                    FreeCAD.Vector(20, 20, 0), FreeCAD.Vector(0, 20, 0),
                    FreeCAD.Vector(0, 0, 0),
                ])
                res = fn(Part.Face(w), {"thickness": 2})
            elif name == "faceFromWire":
                w = Part.makePolygon([FreeCAD.Vector(0, 0, 0), FreeCAD.Vector(10, 0, 0),
                                      FreeCAD.Vector(10, 10, 0), FreeCAD.Vector(0, 10, 0),
                                      FreeCAD.Vector(0, 0, 0)])
                res = fn(w, args)
            else:
                res = fn(box, args)
            if res.isNull():
                raise RuntimeError("null shape")
            vol = getattr(res, "Volume", 0.0)
            print("REF_OK:%s volume=%.3f" % (name, vol))
        except Exception as exc:  # noqa: BLE001
            print("REF_FAIL:%s:%s" % (name, exc))
            # freecadcmd 在 sys.exit(1) 时不刷新 Python stdout 缓冲，失败现场会丢；
            # 显式 flush，保证 REF_FAIL 落到日志里。
            sys.stdout.flush()
            sys.stderr.flush()
            sys.exit(1)
    print("REF_CHECK_OK %d ops" % len(REF_OPS))

# 自检前先报出实际选中的字体：CI 日志里能直接看到参考宏用了哪个字体文件。
try:
    print("FONT:%s" % _resolve_font(None))
except Exception as exc:  # noqa: BLE001
    print("FONT:none (%s)" % exc)

main()
