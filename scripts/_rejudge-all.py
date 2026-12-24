"""临时：对 fixtures/library 下所有归档复跑 cliRun + parity，输出最新判定。"""
import json
import os
import subprocess
import sys

ROOT = r'C:\my\Faicad\faijs-freecad'
FC = r'C:\Program Files\FreeCAD 1.1\bin\freecadcmd.exe'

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
    arc = os.path.join(ROOT, 'fixtures', 'library', bucket, stem)
    step = os.path.join(ROOT, 'out', '_rejudge-%s.step' % stem)
    cmd = 'npx tsx scripts/_run-archive.ts "%s" "%s"' % (arc, step)
    r = subprocess.run(cmd, cwd=ROOT, shell=True, capture_output=True, text=True, timeout=1800)
    out = [ln for ln in (r.stdout or '').splitlines() if ln.startswith('__RUN__')]
    if not out or not json.loads(out[-1][7:]).get('ok'):
        print(stem, 'RUN-FAIL', (r.stdout or '')[-200:], (r.stderr or '')[-200:])
        continue
    env = dict(os.environ, FAIJS_TRUTH_STEP=truth[stem], FAIJS_CAND_STEP=step)
    j = subprocess.run([FC, 'scripts/parity-judge-fc.py'], cwd=ROOT, env=env,
                       capture_output=True, text=True, timeout=1800)
    line = next((ln for ln in (j.stdout or '').splitlines() if ln.startswith('__PARITY__')), None)
    if not line:
        print(stem, 'JUDGE-FAIL', (j.stdout or '')[-300:])
        continue
    o = json.loads(line[len('__PARITY__'):])
    d = o.get('delta', {})
    print('%s %-9s worst=%.6g solids=%s/%s dv=%.3g dA=%.3g size=%s center=%s' % (
        stem, o.get('verdict'), o.get('worst') or -1,
        o.get('truth', {}).get('solids'), o.get('candidate', {}).get('solids'),
        d.get('volume', 0), d.get('area', 0),
        ','.join('%.3g' % v for v in d.get('size', [])),
        ','.join('%.3g' % v for v in d.get('center', []))))
    sys.stdout.flush()
