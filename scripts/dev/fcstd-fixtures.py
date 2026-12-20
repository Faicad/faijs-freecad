"""FreeCAD 1.1.4 模板/枚举夹具生成（开发期，仅 freecadcmd 运行；转换运行时不得引用）。

用法：
    freecadcmd scripts/dev/fcstd-fixtures.py

产物（入库，锁定模板）：
    test/fixtures/fcstd/property-schema.json  — 每种模板对象类型的属性名/属性类型/枚举值表
    test/fixtures/fcstd/templates.FCStd       — 各模板对象类型在 FreeCAD 中真实 addObject 的样板文档
    src/to-fcstd/templates/enums.generated.ts — 由 gen-fcstd-enums.mjs 从 JSON 生成的 TS 常量

本脚本只做「FreeCAD 原生类型有哪些属性/枚举」的事实采集，不做任何几何语义推导。
"""
import json
import os
import sys

import FreeCAD

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
OUT_DIR = os.path.join(ROOT, "test", "fixtures", "fcstd")

# 与 src/to-fcstd/schema.ts 的 OBJECT_SCHEMA 对齐：Phase 1 新增类型时同步登记。
TEMPLATE_TYPES = [
    "App::VarSet", "App::Origin", "App::Line", "App::Plane", "App::Point", "App::Part", "App::Link",
    "Part::Box", "Part::Cylinder", "Part::Cone", "Part::Sphere", "Part::Torus", "Part::Helix",
    "Part::Extrusion", "Part::Revolution", "Part::Fuse", "Part::Cut", "Part::Common",
    "Part::MultiFuse", "Part::MultiCommon", "Part::Compound", "Part::Loft", "Part::Sweep",
    "Part::Mirroring", "Part::Fillet", "Part::Chamfer", "Part::Thickness", "Part::Scale",
    "Part::Offset", "Part::Offset2D", "Part::Feature",
    "PartDesign::Body", "PartDesign::FeatureBase", "PartDesign::Draft",
    "Part::Plane", "Part::DatumPlane", "Part::DatumLine",
    "Sketcher::SketchObject",
]


def probe_doc(doc, doc_name):
    """在给定文档里逐类型 addObject 并采集属性/枚举事实（不 recompute）。"""
    schema = {}
    for t in TEMPLATE_TYPES:
        internal_name = "S_" + t.replace("::", "_")
        try:
            obj = doc.addObject(t, internal_name)
        except Exception as exc:  # noqa: BLE001 - 采集失败如实记录
            schema[t] = {"addObject": False, "error": str(exc)}
            continue
        props = {}
        for p in obj.PropertiesList:
            ptype = obj.getTypeIdOfProperty(p)
            info = {"type": ptype}
            if ptype == "App::PropertyEnumeration":
                try:
                    info["enums"] = list(obj.getEnumerationsOfProperty(p))
                except Exception as exc:  # noqa: BLE001
                    info["enums"] = []
                    info["error"] = str(exc)
            props[p] = info
        schema[t] = {"addObject": True, "props": props}
        print("FX_TYPE", doc_name, t, "ok" if "error" not in schema[t] else "FAIL", len(props))
    return schema


def main():
    os.makedirs(OUT_DIR, exist_ok=True)
    merged = {}
    for label in ("fixtures",):
        doc = FreeCAD.newDocument(label)
        merged = probe_doc(doc, label)
        doc.saveAs(os.path.join(OUT_DIR, "templates.FCStd"))
        FreeCAD.closeDocument(doc.Name)

    schema_path = os.path.join(OUT_DIR, "property-schema.json")
    with open(schema_path, "w", encoding="utf-8", newline="\n") as fh:
        json.dump(merged, fh, ensure_ascii=False, indent=2, sort_keys=True)
        fh.write("\n")

    missing = [t for t, v in merged.items() if not v.get("addObject")]
    print("FX_OK", len(merged), "types ->", schema_path)
    if missing:
        print("FX_MISSING", ",".join(missing))
        sys.exit(1)


main()