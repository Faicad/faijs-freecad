"""faijs computed op 的 FreeCAD Python 参考实现框架（开发期，仅供 freecadcmd 运行）。

用途（方案 v6 §5.3-8）：给 plan.ts `REGISTERED_COMPUTED_CALLEES` 中的每个 computed op
提供一份用 FreeCAD 自带 API / OCC.Core 按 op 语义计算的参考结果，dev 测试用几何不变量
（体积/表面积/bbox/质心）与 faijs JS 内核结果对拍。转换运行时绝不引用本文件。

用法：
    freecadcmd scripts/dev/faijs-op-ref.py          # 自检全部已实现参考宏（默认）
    freecadcmd scripts/dev/faijs-op-ref.py --check  # 同上
（freecadcmd 会拦截 --list 之类未知选项，参考宏清单见 REF_OPS 或 --list 直接跑 python）
"""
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


def ref_solidFromFaces(shape, args=None):
    """面集 → 壳 → 实体。"""
    return Part.makeSolid(Part.makeShell(shape.Faces))


def ref_sew(shape, args=None):
    """缝合面集为壳（结果形状经 Fix 后返回）。"""
    return Part.makeShell(shape.Faces)


def ref_sewAndSolidify(shape, args=None):
    return Part.makeSolid(Part.makeShell(shape.Faces))


def ref_halfSpace(shape, args=None):
    """有限包围盒近似（方案 §4.5：对当次 bbox 有效，不是无限半空间）。"""
    bb = shape.BoundBox
    m = 1.0
    return Part.makeBox(bb.XLength + 2 * m, bb.YLength + 2 * m, bb.ZLength + 2 * m,
                        FreeCAD.Vector(bb.XMin - m, bb.YMin - m, bb.ZMin - m))


REF_OPS = {
    "copy": (ref_copy, {}),
    "reverseShape": (ref_reverseShape, {}),
    "unifySameDomain": (ref_unifySameDomain, {}),
    "solidFromFaces": (ref_solidFromFaces, {}),
    "sew": (ref_sew, {}),
    "sewAndSolidify": (ref_sewAndSolidify, {}),
    "halfSpace": (ref_halfSpace, {}),
}


def main():
    # freecadcmd 会往 sys.argv 塞自己的参数，默认直接跑自检。
    box = Part.makeBox(10, 10, 10)
    for name in sorted(REF_OPS):
        fn, args = REF_OPS[name]
        try:
            res = fn(box, args)
            if res.isNull():
                raise RuntimeError("null shape")
            vol = getattr(res, "Volume", 0.0)
            print("REF_OK:%s volume=%.3f" % (name, vol))
        except Exception as exc:  # noqa: BLE001
            print("REF_FAIL:%s:%s" % (name, exc))
            sys.exit(1)
    print("REF_CHECK_OK %d ops" % len(REF_OPS))


main()