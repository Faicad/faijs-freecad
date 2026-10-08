#!/usr/bin/env python3
"""R-1 diagnostic: dump one FCStd object's XML (Document.xml) by object name.

Usage:
    python scripts/rc1-dump-object.py <file.fcstd> <ObjectName> [ObjectName...]
"""
import sys
import zipfile

path = sys.argv[1]
names = sys.argv[2:]
with zipfile.ZipFile(path) as z:
    xml = z.read("Document.xml").decode("utf-8", "replace")

for name in names:
    key = '<Object name="%s"' % name
    i = xml.find(key)
    if i < 0:
        print(f"--- {name}: NOT FOUND")
        continue
    j = xml.find('<Object ', i + 1)
    j = len(xml) if j < 0 else j
    print(f"--- {name} ---")
    print(xml[i:j].rstrip())
