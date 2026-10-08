#!/usr/bin/env python3
"""R-4 画像：对给定 rel 列表 dump Document.xml 的对象类型直方图 + 关键属性。

用法： python scripts/r4-profile-samples.py <listFile> [maxPerType]
"""
import collections
import os
import sys
import zipfile

sys.stdout.reconfigure(encoding="utf-8")
LIB = r"D:/Faicad/FreeCAD-library"


def objs(xml: bytes):
    """粗糙切分 <Object name=... type=...> 块。"""
    import re
    out = []
    for m in re.finditer(rb"<Object\b[^>]*>", xml):
        tag = m.group(0).decode("utf-8", "replace")
        name = ""
        typ = ""
        nm = re.search(r'name="([^"]*)"', tag)
        tm = re.search(r'type="([^"]*)"', tag)
        if nm:
            name = nm.group(1)
        if tm:
            typ = tm.group(1)
        out.append((name, typ))
    return out


def main():
    lst = sys.argv[1]
    rels = [l.strip() for l in open(lst, encoding="utf-8") if l.strip()]
    for rel in rels:
        p = os.path.join(LIB, rel.replace("\\", "/"))
        if not os.path.exists(p):
            print(f"### {rel}\n    MISSING")
            continue
        try:
            with zipfile.ZipFile(p) as z:
                xml = z.read("Document.xml")
        except Exception as e:
            print(f"### {rel}\n    UNZIP FAIL {e}")
            continue
        oo = objs(xml)
        hist = collections.Counter(t for _, t in oo)
        # 是否有 3D 成形特征
        solidish = [t for t in hist if any(
            k in t for k in ("Pad", "Pocket", "Revolution", "Groove", "Loft", "Sweep",
                             "Extrusion", "Mirroring", "Boolean", "Fillet", "Chamfer",
                             "MultiTransform", "PolarPattern", "LinearPattern", "Thickness"))]
        # 成形特征的 Placement
        print(f"### {rel}")
        print("    types:", dict(hist))
        print("    solid-ish:", solidish if solidish else "NONE")
        for name, typ in oo:
            if typ in ("PartDesign::Revolution", "Part::Revolution", "PartDesign::Groove"):
                i = xml.decode("utf-8", "replace").find(f'name="{name}"')
                seg = xml[i:i + 4000].decode("utf-8", "replace") if i >= 0 else ""
                import re
                for key in ("Base", "Axis", "Angle", "Source", "Profile", "Sketch", "Midplane", "Symmetric"):
                    m = re.search(rf'<Property name="{key}"[^>]*>(.*?)</Property>', seg, re.S)
                    if m:
                        print(f"      {name}.{key} = {m.group(1).strip()[:180]}")
        # 每个对象的 Placement（前 3 个非恒等）
        import re
        dec = xml.decode("utf-8", "replace")
        shown = 0
        for name, typ in oo:
            i = dec.find(f'name="{name}"')
            if i < 0:
                continue
            seg = dec[i:i + 4000]
            m = re.search(r'<Property name="Placement"[^>]*>(.*?)</Property>', seg, re.S)
            if not m:
                continue
            body = m.group(1).strip()
            if "0,0,0,1" in body.replace(" ", "") or body == "":
                continue
            print(f"      PLACEMENT {name}({typ}) = {body[:200]}")
            shown += 1
            if shown >= 4:
                break


if __name__ == "__main__":
    main()
