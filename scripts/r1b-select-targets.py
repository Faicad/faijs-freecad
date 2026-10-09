#!/usr/bin/env python3
"""R-1b target selection.

From the R-1 regression set (rc1-before-after.json) and the G3 census
(rc1-g3-census-*.json), list the products whose lost RUN-OK relied on the
`no Profile link` identity fallback.

That subset is the recoverable one: the replay predictor (edge-remap
`singleStepShape`) only read `Profile`/`Sections`, while the emitter
(feature-translate `profileLink`) has long accepted the legacy `Sketch`
spelling written by FreeCAD <= 0.19. Completing the predictor to the same
double spelling lets those replays run again — recovery is still gated by the
fingerprint match, so this is not a blanket relaxation.

Usage:
    python scripts/r1b-select-targets.py [outDir]
"""
import glob
import json
import os
import re
import sys

REPO = r"D:/Faicad/faijs-freecad"
OUT = sys.argv[1] if len(sys.argv) > 1 else r"D:/Faicad/fcstd-port/out"


def norm(p):
    return str(p).replace("\\", "/").lower()


def norm_reason(s):
    s = str(s or "")
    m = re.match(r"^build:\s*[A-Za-z_]+[0-9]*:\s*(.*)$", s)
    if m:
        return m.group(1).strip()
    return s


def main():
    with open(os.path.join(OUT, "rc1-before-after.json"), encoding="utf-8") as fh:
        before_after = json.load(fh)
    regressions = [r["rel"] for r in before_after["regressions"]]

    census = {}
    for fn in sorted(glob.glob(os.path.join(REPO, "out", "rc1-g3-census-*.json"))):
        with open(fn, encoding="utf-8") as fh:
            for row in json.load(fh):
                census[norm(row["rel"])] = row

    sel = []
    for rel in regressions:
        row = census.get(norm(rel))
        reasons = {
            norm_reason(t.get("swallowed"))
            for t in (row or {}).get("targets", [])
            if t.get("branch") == "ok-identity"
        }
        if any("no Profile link" in r for r in reasons):
            sel.append(rel)

    print(f"regressions: {len(regressions)}  no-Profile-link: {len(sel)}")
    dest = os.path.join(OUT, "r1b-profile-link.txt")
    with open(dest, "w", encoding="utf-8") as fh:
        for rel in sorted(sel):
            fh.write(rel + "\n")
    print("wrote", dest)


if __name__ == "__main__":
    main()