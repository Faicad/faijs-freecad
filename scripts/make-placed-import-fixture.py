"""Regenerate fixtures/placed-import/001.FCStd — S1a placed-import subelement fixture.

Run with FreeCAD 26.3.0 (test infrastructure only; the converter never calls FreeCAD):

    C:/Users/YYY/AppData/Local/FreeCAD/bin/freecadcmd.exe scripts/make-placed-import-fixture.py [out.FCStd]

Fixture shape (all generated and saved by FreeCAD, no hand-written XML/BREP):

  - Imported : Part::Feature holding a non-prismatic solid (box filleted on two
               perpendicular edges) with a non-identity Placement P;
  - Fillet   : PartDesign::Fillet on Imported Edge1 (radius 0.5), root object.

After FreeCAD saves the document, the top-level Location in Imported.Shape.brp is
rewritten to identity so that the asset stores local-frame geometry while
Document.xml keeps Placement P. That is the "non-pre-placed embedded frame"
variant real FCStd assets exhibit (see src/codegen.ts prePlacedAssets note:
some library assets embed Placement in the .brp Locations header, others do not).
The converter must therefore emit:

    let Imported = cad.import_brep({ asset: "Imported.Shape" });
    let Imported__place = cad.place(Imported, P);
    let Fillet = cad.fillet(Imported__place, { edges: [cad.edgeN(Imported__place, 1)], radius: 0.5 });

and prove Edge1 via the S1a placed-import-witness (signature-sequence equality
under transform) instead of dropping to L3'.

Why the two perpendicular fillets on Imported: a plain box or a single-edge
filleted box is structurally rebuilt as a prism (L2 sketchOnPlane + extrude,
which carries a sketch frame and suppresses the M8.3 cad.place); two
perpendicular cylindrical faces break that prism reconstruction so Imported
stays an L3' shape-asset import, which is the target class for placed-import
subelement evidence.
"""
import os
import sys
import zipfile

import FreeCAD as App
import Part
import PartDesign  # noqa: F401 (registers PartDesign::Fillet)


def main():
    here = os.path.dirname(os.path.abspath(__file__))
    out_arg = next((a for a in sys.argv[1:] if a.lower().endswith(".fcstd")), None)
    out = os.path.abspath(out_arg or os.path.join(here, "..", "fixtures", "placed-import", "001.FCStd"))
    os.makedirs(os.path.dirname(out), exist_ok=True)

    doc = App.newDocument("PlacedImportSubelement")
    pl = App.Placement(App.Vector(20, 5, 3), App.Rotation(App.Vector(0, 0, 1), 30))

    base = doc.addObject("Part::Feature", "Imported")
    box = Part.makeBox(10, 10, 10)
    vertical = next(e for e in box.Edges if abs(e.tangentAt(e.FirstParameter).z) > 0.9)
    along_x = next(e for e in box.Edges if abs(e.tangentAt(e.FirstParameter).x) > 0.9)
    s = box.makeFillet(1.0, [vertical, along_x])
    base.Shape = s
    base.Placement = pl

    placed = s.copy()
    placed.Placement = pl
    f = placed.makeFillet(0.5, [placed.Edges[0]])

    fil = doc.addObject("PartDesign::Fillet", "Fillet")
    fil.Base = (base, ["Edge1"])
    fil.Radius = 0.5
    fil.Placement = pl
    fil.Shape = f

    tmp = out + ".tmp.FCStd"
    doc.saveAs(tmp)
    App.closeDocument(doc.Name)

    with zipfile.ZipFile(tmp, "r") as zin, zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as zout:
        for item in zin.infolist():
            data = zin.read(item.filename)
            if item.filename == "Imported.Shape.brp":
                text = data.decode("latin1")
                lines = text.split("\n")
                li = next(i for i, l in enumerate(lines) if l.startswith("Locations "))
                j = li + 2
                while len([x for x in lines[j].split() if x]) < 4:
                    j += 1
                lines[j] = "1 0 0 0"
                lines[j + 1] = "0 1 0 0"
                lines[j + 2] = "0 0 1 0"
                data = "\n".join(lines).encode("latin1")
            zout.writestr(item, data)
    os.remove(tmp)
    print("wrote %s (Imported vol=%.9f, Fillet vol=%.9f)" % (out, s.Volume, f.Volume))


main()