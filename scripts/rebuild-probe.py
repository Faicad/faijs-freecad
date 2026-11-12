#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""P2 rebuild probe — FreeCAD-python side (2026-11-12).

Reads the manifest written by rebuild-probe.mjs, loads each extracted
`.brp` with `Part.read` (same OCCT engine the truth side uses), and
classifies the shape: root shape type, per-face surface kinds, per-edge
curve kinds, topology counts and scalar invariants.

Ground-truth classification only — no decisions here. The TS driver
aggregates these rows into family buckets for the P2 rebuild targeting
(docs/plans/2026-11-11-forced-parametric-fcstd-plan.md §6 P2).

Usage (called by rebuild-probe.mjs, not by hand):
  <freecad-python> rebuild-probe.py <manifest.json> <rows.json>
"""

import json
import sys
import traceback

import FreeCAD  # noqa: F401  (initializes the Part module's kernel)
import Part


def geom_kind(g):
    """Stable surface/curve kind name across FreeCAD versions.

    `TypeId` is e.g. "GeomPlane" / "GeomBSplineSurface" — strip the "Geom"
    prefix so the TS-side bucket predicates (Plane/Cylinder/Line/…) match.
    Some degenerate/seam edges have no resolvable curve (`e.Curve` raises
    "undefined curve type") — the caller catches per-item and records
    "Undefined" instead of failing the whole shape.
    """
    tid = getattr(g, "TypeId", None)
    if isinstance(tid, str) and tid:
        name = tid.rsplit("::", 1)[-1]
        return name[4:] if name.startswith("Geom") else name
    return type(g).__name__


def classify(path):
    shape = Part.read(path)
    row = {
        "ok": True,
        "shapeType": shape.ShapeType,
        "faceCount": len(shape.Faces),
        "edgeCount": len(shape.Edges),
        "vertexCount": len(shape.Vertexes),
        "wireCount": len(shape.Wires),
        "shellCount": len(shape.Shells),
        "solidCount": len(shape.Solids),
        "closed": shape.isClosed(),
        "valid": shape.isValid(),
        "volume": shape.Volume,
        "area": shape.Area,
    }
    surfaces = {}
    for f in shape.Faces:
        try:
            k = geom_kind(f.Surface)
        except Exception:  # noqa: BLE001 - degenerate surface: record, don't fail
            k = "Undefined"
        surfaces[k] = surfaces.get(k, 0) + 1
    row["surfaces"] = surfaces
    curves = {}
    for e in shape.Edges:
        try:
            k = geom_kind(e.Curve)
        except Exception:  # noqa: BLE001 - e.g. "undefined curve type" on degenerates
            k = "Undefined"
        curves[k] = curves.get(k, 0) + 1
    row["curves"] = curves
    return row


def main():
    manifest_path, out_path = sys.argv[1], sys.argv[2]
    with open(manifest_path, "r", encoding="utf-8") as fh:
        manifest = json.load(fh)
    rows = {}
    for i, entry in enumerate(manifest):
        eid = entry["id"]
        try:
            rows[eid] = classify(entry["brpPath"])
        except Exception as exc:  # noqa: BLE001 - probe must survive bad shapes
            rows[eid] = {
                "ok": False,
                "error": "%s: %s" % (type(exc).__name__, exc),
                "tb": traceback.format_exc(limit=3),
            }
        if (i + 1) % 200 == 0:
            sys.stderr.write("[probe] %d/%d\n" % (i + 1, len(manifest)))
            sys.stderr.flush()
    with open(out_path, "w", encoding="utf-8") as fh:
        json.dump(rows, fh, ensure_ascii=False)
    sys.stderr.write("[probe] done: %d rows\n" % len(rows))


main()
