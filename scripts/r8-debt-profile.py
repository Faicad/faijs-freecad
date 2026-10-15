#!/usr/bin/env python3
"""R-8 debt triage: profile the unexplained 2026-10-10 regressions.

The 34 RUN-OK regressions reported by `out/r8-attrib.mjs` split into
13 already explained by R-1's directed retest and 21 unexplained. Of those
21, twelve are TIMEOUTs (heavy products; the isolated rerun recovered most of
them) and the rest are real status changes. This profiles the real ones to
decide whether the R-8 axis-table + rotated-local-axis change is responsible:

  * does the document even contain a Revolution/Groove/Pattern?
  * does its ReferenceAxis name V_Axis / N_Axis (the two mappings R-8 fixed)?
  * is the linked sketch's Placement non-identity (the case R-8 v2 rotates)?

If a sample has no V/N_Axis reference at all, R-8 cannot be its cause and the
regression belongs to some earlier batch or to the kernel.

READ-ONLY over Document.xml.

Usage:
    python scripts/r8-debt-profile.py [list.txt]
"""
import json
import os
import re
import sys
import zipfile

CORPUS = r"D:/Faicad/FreeCAD-library"
DEFAULT_LIST = r"D:/Faicad/faijs-freecad/out/r8-debt-only.txt"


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


def prop_value(block, prop):
    m = re.search(r'<Property name="%s"[^>]*>(.*?)</Property>' % re.escape(prop), block, re.S)
    return m.group(1).strip() if m else None


def placement_of(block):
    """Return the raw Placement value (or None) for an object block."""
    return prop_value(block, 'Placement')


def main():
    list_path = sys.argv[1] if len(sys.argv) > 1 else DEFAULT_LIST
    with open(list_path, encoding='utf-8') as fh:
        rels = [l.strip() for l in fh if l.strip() and not l.startswith('#')]

    for rel in rels:
        path = os.path.join(CORPUS, rel.replace('\\', '/'))
        print('=== %s' % rel)
        if not os.path.exists(path):
            print('  MISSING FILE')
            continue
        with zipfile.ZipFile(path) as z:
            xml = z.read('Document.xml').decode('utf-8', 'replace')
        types = object_types(xml)
        rots = [(n, t) for n, t in types
                if t in ('Part::Revolution', 'PartDesign::Revolution', 'PartDesign::Groove',
                         'PartDesign::PolarPattern', 'PartDesign::LinearPattern')]
        sketches = [n for n, t in types if 'Sketch' in t]
        print('  objects: %d | revolve/pattern: %s | sketches: %d'
              % (len(types), [f'{n}({t})' for n, t in rots], len(sketches)))
        hit = False
        for name, typ in rots:
            block = block_of(xml, name) or ''
            axis = prop_value(block, 'ReferenceAxis') or prop_value(block, 'Axis')
            print('  %s (%s): ReferenceAxis/Axis = %s' % (name, typ, ' '.join((axis or '(none)').split())[:120]))
            if axis and re.search(r'V_Axis|N_Axis|H_Axis', axis, re.I):
                hit = True
        # non-identity sketch placements matter only if some axis ref is local
        if hit:
            for s in sketches:
                blk = block_of(xml, s) or ''
                pl = placement_of(blk)
                if pl:
                    m = re.search(r'<Q\s+value="([^"]*)"', pl)
                    q = m.group(1) if m else '?'
                    ident = bool(re.match(r'^\s*0(\.0+)?\s+0(\.0+)?\s+0(\.0+)?\s+1(\.0+)?\s*$', q))
                    print('    sketch %s Q=%s %s' % (s, q, 'IDENTITY' if ident else 'ROTATED'))
        print('  R-8 reachable: %s' % ('YES — local axis ref present' if hit else 'NO — no H/V/N_Axis reference'))


if __name__ == '__main__':
    main()
