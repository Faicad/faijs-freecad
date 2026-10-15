#!/usr/bin/env python3
"""R-8 v2 axis probe — prove v2 changes the EMITTED world axis for the delta set.

The status-only comparison (r8-v2-compare.mjs) found v1==v2 on every measured
product. That is NOT evidence v2 is a no-op: v2 rotates the linked sketch's
LOCAL axis (V=+Y, H=+X, N=+Z) by the sketch's placement quaternion to get the
WORLD axis direction used by Revolve/Groove/Pattern. A rotated sketch's world
axis differs from v1's fixed world vector ([0,0,1]/[1,0,0]/[1,0,0]) — but the
status (RUN-OK / CONV-FAIL) is unaffected by the direction, so the comparator
sees nothing.

This script reads the SAME data the translator reads and computes, for each
product, the v1 axis (old fixed vector) vs the v2 axis (rotated local axis),
and reports the angle between them. A non-zero angle = v2 genuinely changes the
emitted geometry for that product.

Quaternion convention: FCStd <Q value="x y z w"/> — index 3 is the real part
w (matches r8-v2-blast.is_identity). Rotation matrix is the standard Hamilton
(w,x,y,z) form.

Usage:
    python scripts/r8-axis-probe.py <list.txt>
"""
import math
import os
import re
import sys
import zipfile

CORPUS = r"D:/Faicad/FreeCAD-library"
LOCAL_AXIS = {"V_AXIS": (0.0, 1.0, 0.0), "H_AXIS": (1.0, 0.0, 0.0), "N_AXIS": (0.0, 0.0, 1.0)}
# OLD parseReferenceAxis mapping (pre-acc8bf6): V_Axis -> +Z, N_Axis -> +X, H_Axis -> +X
V1_AXIS = {"V_AXIS": (0.0, 0.0, 1.0), "H_AXIS": (1.0, 0.0, 0.0), "N_AXIS": (1.0, 0.0, 0.0)}


def block_of(xml, name):
    i = xml.find('<Object name="%s"' % name)
    if i < 0:
        return None
    j = xml.find('<Object ', i + 1)
    return xml[i:j] if j > 0 else xml[i:]


def placement_of(xml, name):
    """Return ((x,y,z,w) quaternion, (px,py,pz) position) or None."""
    blk = block_of(xml, name)
    if not blk:
        return None
    m = re.search(r'<Property name="Placement"[^>]*>(.*?)</Property>', blk, re.S)
    if not m:
        return None
    body = m.group(1)
    q = re.search(r'<Q\s+value="([^"]*)"', body)
    quat = None
    if q:
        nums = [float(x) for x in re.findall(r'-?\d+(?:\.\d+)?(?:e-?\d+)?', q.group(1))]
        if len(nums) >= 4:
            quat = tuple(nums[:4])
    else:
        comps = re.search(r'Q0="([^"]*)"\s+Q1="([^"]*)"\s+Q2="([^"]*)"\s+Q3="([^"]*)"', body)
        if comps:
            quat = tuple(float(c) for c in comps.groups())
    pos = None
    p = re.search(r'<Position\s+value="([^"]*)"', body) or re.search(r'PosX="([^"]*)"\s+PosY="([^"]*)"\s+PosZ="([^"]*)"', body)
    if p:
        nums = [float(x) for x in re.findall(r'-?\d+(?:\.\d+)?(?:e-?\d+)?', p.group(1))]
        if len(nums) >= 3:
            pos = tuple(nums[:3])
    return (quat, pos)


def rot_mat(q):
    x, y, z, w = q
    xx, yy, zz = x * x, y * y, z * z
    xy, xz, yz = x * y, x * z, y * z
    wx, wy, wz = w * x, w * y, w * z
    return [
        [1 - 2 * (yy + zz), 2 * (xy - wz), 2 * (xz + wy)],
        [2 * (xy + wz), 1 - 2 * (xx + zz), 2 * (yz - wx)],
        [2 * (xz - wy), 2 * (yz + wx), 1 - 2 * (xx + yy)],
    ]


def apply(m, v):
    return tuple(m[i][0] * v[0] + m[i][1] * v[1] + m[i][2] * v[2] for i in range(3))


def angle_between(a, b):
    la = math.sqrt(sum(x * x for x in a))
    lb = math.sqrt(sum(x * x for x in b))
    if la < 1e-12 or lb < 1e-12:
        return float('nan')
    dot = sum(x * y for x, y in zip(a, b)) / (la * lb)
    dot = max(-1.0, min(1.0, dot))
    return math.degrees(math.acos(dot))


def main():
    list_path = sys.argv[1] if len(sys.argv) > 1 else r"D:/Faicad/faijs-freecad/out/r8-axis-probe-list.txt"
    with open(list_path, encoding='utf-8') as fh:
        rels = [l.strip() for l in fh if l.strip() and not l.startswith('#')]

    total_refs = 0
    changed = 0
    prods_changed = 0
    for rel in rels:
        path = os.path.join(CORPUS, rel.replace('\\', '/'))
        if not os.path.exists(path):
            print(f"[MISSING] {rel}")
            continue
        try:
            with zipfile.ZipFile(path) as z:
                xml = z.read('Document.xml').decode('utf-8', 'replace')
        except Exception as exc:  # noqa: BLE001
            print(f"[ZIP-ERR] {rel}: {exc}")
            continue
        objs = {}
        for m in re.finditer(r'<Object\s+([^>]*)>', xml):
            attrs = dict(re.findall(r'(\w+)="([^"]*)"', m.group(1)))
            if 'name' in attrs and 'type' in attrs:
                objs[attrs['name']] = attrs['type']
        sketch_names = {n for n, t in objs.items() if 'Sketch' in t}
        print(f"\n=== {rel} ===")
        found = False
        prod_changed = False
        for m in re.finditer(r'<Property name="(?:ReferenceAxis|Axis)"[^>]*>(.*?)</Property>', xml, re.S):
            body = m.group(1)
            sub = re.search(r'<Sub\s+value="([^"]*)"', body)
            link = re.search(r'<Link(?:Sub)?\s+value="([^"]*)"', body)
            obj_name = link.group(1).split(';')[0] if link else ''
            sub_name = sub.group(1) if sub else ''
            key = None
            for k in ('V_Axis', 'H_Axis', 'N_Axis'):
                if re.search(k, sub_name, re.I):
                    key = k.upper()
                    break
            if not key:
                continue
            found = True
            total_refs += 1
            if obj_name in sketch_names:
                pl = placement_of(xml, obj_name)
                if pl is None or pl[0] is None:
                    print(f"  {obj_name}/{sub_name}: NO placement -> v2 falls back to local (v1==v2 only if local==fixed)")
                    if LOCAL_AXIS[key] != V1_AXIS[key]:
                        changed += 1
                        prod_changed = True
                    continue
                q, pos = pl
                r = rot_mat(q)
                v2_dir = apply(r, LOCAL_AXIS[key])
                v1_dir = V1_AXIS[key]
                v2_at = pos if pos else (0.0, 0.0, 0.0)
                ang = angle_between(v1_dir, v2_dir)
                at_off = math.sqrt(sum(x * x for x in v2_at))
                # v2 differs from v1 if the DIRECTION changes OR the axis line's
                # point-of-passage leaves the origin (v1 always uses origin).
                dir_changed = ang > 1e-6
                at_changed = at_off > 1e-6
                ref_changed = dir_changed or at_changed
                flag = "  <-- v2 CHANGES (dir)" if dir_changed else ("  <-- v2 CHANGES (at only)" if at_changed else "  (coincidentally identical)")
                print(f"  {obj_name}/{sub_name}: Q=({q[0]:.3f},{q[1]:.3f},{q[2]:.3f},{q[3]:.3f}) at=({v2_at[0]:.3f},{v2_at[1]:.3f},{v2_at[2]:.3f})")
                print(f"      v1 = dir({v1_dir[0]:.2f},{v1_dir[1]:.2f},{v1_dir[2]:.2f}) at(0,0,0)")
                print(f"      v2 = dir({v2_dir[0]:.2f},{v2_dir[1]:.2f},{v2_dir[2]:.2f}) at=({v2_at[0]:.2f},{v2_at[1]:.2f},{v2_at[2]:.2f})  dAng={ang:.1f}deg{flag}")
                if ref_changed:
                    changed += 1
                    prod_changed = True
            else:
                print(f"  {obj_name}/{sub_name}: link target not a sketch -> v1==v2 (fixed vector)")
        if not found:
            print("  (no V/H/N_Axis reference found)")
        if prod_changed:
            prods_changed += 1

    print(f"\n=== SUMMARY ===")
    print(f"products probed      : {len(rels)}")
    print(f"axis refs found      : {total_refs}")
    print(f"refs v2 CHANGES      : {changed}  (direction and/or axis-line position)")
    print(f"products with >=1 chg : {prods_changed}")
    print("(a v2-changed ref means the emitted world axis (direction or the axis")
    print(" line's point-of-passage) differs from v1 -> v2 has a real geometric")
    print(" effect that the status-only comparison cannot see)")


if __name__ == '__main__':
    main()
