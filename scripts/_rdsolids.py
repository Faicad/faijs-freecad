import os
import FreeCAD, Part

path = os.environ['FAIJS_STEP']
shapes = Part.read(path)
if hasattr(shapes, 'Solids'):
    sols = list(shapes.Solids)
else:
    sols = [shapes]
print('SOLIDS', len(sols))
out = []
for s in sols:
    b = s.BoundBox
    out.append((
        round(s.Volume, 6),
        round(b.XMin, 5), round(b.YMin, 5), round(b.ZMin, 5),
        round(b.XMax, 5), round(b.YMax, 5), round(b.ZMax, 5),
    ))
for row in sorted(out):
    print(row)
