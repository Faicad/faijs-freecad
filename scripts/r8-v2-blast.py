#!/usr/bin/env python3
"""R-8 v2 blast radius: which products does the rotated-local-axis fix touch?

R-8 shipped in two commits' worth of change:

  v1 — `parseReferenceAxis` table: V_Axis +Z -> +Y, N_Axis +X -> +Z.
       Touches every product that references V_Axis/N_Axis at all.
  v2 — `resolveAxisRef`: H/V/N_Axis are now rotated by the LINKED SKETCH's
       placement quaternion before being used as a world direction. For an
       identity-placement sketch this is a no-op, so v2's own delta is exactly
       the intersection: local-axis reference AND a rotated sketch.

v2 landed on 2026-10-10 23:38 with unit tests only — the 908-product rerun in
`out/r8-rerun-sweep.log` predates it (05:39). This script isolates the set v2
actually changes so it can be re-measured, instead of re-running all 908.

READ-ONLY over Document.xml.

Usage:
    python scripts/r8-v2-blast.py [list.txt] [out.txt]
"""
import collections
import os
import re
import sys
import zipfile

CORPUS = r"D:/Faicad/FreeCAD-library"
DEFAULT_LIST = r"D:/Faicad/faijs-freecad/out/r8-axis-affected-rels.txt"


def object_types(xml):
    out = []
    for m in re.finditer(r'<Object\s+([^>]*)>', xml):
        attrs = dict(re.findall(r'(\w+)="([^"]*)"', m.group(1)))
        if 'type' in attrs:
            out.append((attrs.get('name', '?'), attrs['type']))
    return out


def block_of(xml, name):
    i = xml.find('<Object name="%s"' % name)
    if i < 0:
        return None
    j = xml.find('<Object ', i + 1)
    return xml[i:j] if j > 0 else xml[i:]


def sketch_quaternion(xml, name):
    """Sketch placement quaternion, as [q0,q1,q2,q3] or None.

    GOTCHA: FCStd serialises `App::PropertyPlacement` two ways depending on the
    writer version — inline attributes (`Q0="0" Q1="0" Q2="0" Q3="1"`) and a
    child element (`<Q value="0 0 0 1"/>`). Reading only the child element
    silently reports "no placement" for every modern file, which is how the
    first pass of this census concluded "0 rotated sketches".
    """
    blk = block_of(xml, name)
    if not blk:
        return None
    m = re.search(r'<Property name="Placement"[^>]*>(.*?)</Property>', blk, re.S)
    if not m:
        return None
    body = m.group(1)
    q = re.search(r'<Q\s+value="([^"]*)"', body)
    if q:
        return q.group(1).strip()
    comps = re.search(r'Q0="([^"]*)"\s+Q1="([^"]*)"\s+Q2="([^"]*)"\s+Q3="([^"]*)"', body)
    if comps:
        return ' '.join(comps.groups())
    return None


def is_identity(q):
    if q is None:
        return True  # unknown => treat as identity (no v2 delta)
    nums = [float(x) for x in re.findall(r'-?\d+(?:\.\d+)?(?:e-?\d+)?', q)]
    if len(nums) < 4:
        return True
    return abs(nums[0]) < 1e-12 and abs(nums[1]) < 1e-12 and abs(nums[2]) < 1e-12 and abs(abs(nums[3]) - 1) < 1e-12


def main():
    list_path = sys.argv[1] if len(sys.argv) > 1 else DEFAULT_LIST
    out_path = sys.argv[2] if len(sys.argv) > 2 else r"D:/Faicad/faijs-freecad/out/r8-v2-blast.txt"
    with open(list_path, encoding='utf-8') as fh:
        rels = [l.strip() for l in fh if l.strip() and not l.startswith('#')]

    v2_hits = []       # local axis ref + rotated sketch  => v2 changes these
    v1_only = []       # local axis ref, identity sketch   => v1 already measured
    no_axis = []       # no local axis ref at all          => untouched by R-8
    detail_only = []   # verbose dump for the first few v1_only samples
    reasons = collections.Counter()

    for rel in rels:
        path = os.path.join(CORPUS, rel.replace('\\', '/'))
        if not os.path.exists(path):
            reasons['missing-file'] += 1
            continue
        try:
            with zipfile.ZipFile(path) as z:
                xml = z.read('Document.xml').decode('utf-8', 'replace')
        except Exception as exc:  # noqa: BLE001 - read-only census, keep going
            reasons[f'zip-error:{type(exc).__name__}'] += 1
            continue
        types = object_types(xml)
        sketch_names = {n for n, t in types if 'Sketch' in t}
        refs = []
        for m in re.finditer(r'<Property name="(?:ReferenceAxis|Axis)"[^>]*>(.*?)</Property>', xml, re.S):
            body = m.group(1)
            if not re.search(r'V_Axis|N_Axis|H_Axis', body, re.I):
                continue
            obj = re.search(r'<Link(?:Sub)?(?:\s+value="([^"]*)")?', body)
            sub = re.search(r'<Sub\s+value="([^"]*)"', body)
            refs.append((obj.group(1) if obj else '', sub.group(1) if sub else ''))
        if not refs:
            no_axis.append(rel)
            continue
        rotated = False
        detail = []
        for obj_name, sub_name in refs:
            q = sketch_quaternion(xml, obj_name) if obj_name in sketch_names else None
            detail.append(f"{obj_name}/{sub_name}{'[sketch,Q=%s]' % q if q is not None else '' if obj_name in sketch_names else '[not-a-sketch]'}")
            if obj_name in sketch_names and not is_identity(q):
                rotated = True
        if len(detail_only) < 12:
            detail_only.append(f"{rel}\n      sketches={sorted(sketch_names)}\n      refs={detail}")
        (v2_hits if rotated else v1_only).append(rel)

    with open(out_path, 'w', encoding='utf-8') as fh:
        for rel in v2_hits:
            fh.write(rel + '\n')

    print('scanned          :', len(rels))
    print('v2 delta (rotated):', len(v2_hits), '->', out_path)
    print('v1 only (identity):', len(v1_only))
    print('no local axis ref:', len(no_axis))
    if reasons:
        print('anomalies        :', dict(reasons))
    print('')
    print('--- v2 delta set (first 40) ---')
    for rel in v2_hits[:40]:
        print(' ', rel)
    if detail_only:
        print('')
        print('--- v1_only samples: why not rotated ---')
        for d in detail_only:
            print(' ', d)


if __name__ == '__main__':
    main()
