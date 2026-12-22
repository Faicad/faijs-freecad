"""临时：用 occt-wasm 第二读数通道（scripts/_judge-occt.mjs）复判 fixtures/library。

背景：parity-judge-fc.py 的 FreeCAD `Part.read` 会对 B 样条面做重构失真，把几何
一致的样本推到 NEAR/MISMATCH。本驱动复用 out/_rejudge-<stem>.step 作为候选（与
_rejudge-all.py 同一产物），只换读数通道。

用法：python scripts/_rejudge-occt.py <stems...>   （缺省 = 三个桶全部归档）
输出每行：stem <桶> <occt判定> worst=... solids=t/c dv=... dA=... size=...
"""
import json
import os
import subprocess
import sys

ROOT = r'C:\my\Faicad\faijs-freecad'

truth = {}
for ln in open(os.path.join(ROOT, 'out', 'library-truth', 'truth.jsonl'), encoding='utf-8'):
    r = json.loads(ln)
    truth[r['file'][:3]] = os.path.join(ROOT, 'out', 'library-truth', 'steps', r['step'])

stems = sys.argv[1:]
if not stems:
    stems = sorted(d for b in ('MATCH', 'NEAR', 'MISMATCH')
                   for d in os.listdir(os.path.join(ROOT, 'fixtures', 'library', b))
                   if not d.startswith('.'))

for stem in stems:
    bucket = next(b for b in ('MATCH', 'NEAR', 'MISMATCH')
                  if os.path.isdir(os.path.join(ROOT, 'fixtures', 'library', b, stem)))
    cand = os.path.join(ROOT, 'out', '_rejudge-%s.step' % stem)
    if not os.path.exists(cand):
        print('%s %-9s NO-CANDIDATE' % (stem, bucket), flush=True)
        continue
    p = subprocess.run(['node', 'scripts/_judge-occt.mjs', truth[stem], cand],
                       cwd=ROOT, capture_output=True, text=True, timeout=7200)
    line = next((ln for ln in (p.stdout or '').splitlines() if ln.startswith('__OCCTJ__')), None)
    if not line:
        print('%s %-9s JUDGE-FAIL %s' % (stem, bucket, (p.stderr or '')[-200:]), flush=True)
        continue
    o = json.loads(line[len('__OCCTJ__'):])
    if not o.get('ok'):
        print('%s %-9s ERROR %s' % (stem, bucket, o.get('error')), flush=True)
        continue
    d = o['delta']
    print('%s %-9s %-9s worst=%.3g solids=%s/%s dv=%.3g dA=%.3g faces=%s/%s size=%s center=%s' % (
        stem, bucket, o['verdict'], o['worst'],
        o['truth']['solids'], o['candidate']['solids'],
        d['volume'], d['area'], o['truth']['faces'], o['candidate']['faces'],
        ','.join('%.3g' % v for v in d['size']),
        ','.join('%.3g' % v for v in d['center'])), flush=True)
