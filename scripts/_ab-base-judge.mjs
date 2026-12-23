/** 临时：对旧代码基线产物 out/library-v11/steps/*.step 用同一判据判定，落 _abbase.jsonl。 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = process.cwd();
const BASE = join(ROOT, 'out', 'library-v11', 'steps');
const TRUTH = join(ROOT, 'out', 'library-truth', 'steps');
const FREECADCMD = 'C:/Program Files/FreeCAD 1.1/bin/freecadcmd.exe';

const truthByStem = new Map();
for (const line of readFileSync(join(ROOT, 'out', 'library-truth', 'truth.jsonl'), 'utf8').split('\n')) {
  if (!line.trim()) continue;
  const rec = JSON.parse(line);
  if (rec.ok && rec.step) truthByStem.set(String(rec.file).replace(/\.FCStd$/i, ''), rec.step);
}

const rows = readFileSync(join(ROOT, 'out', 'library-v11', 'rows.jsonl'), 'utf8')
  .split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l));

function judge(stepPath, truthPath) {
  const r = spawnSync(FREECADCMD, [join(ROOT, 'scripts', 'parity-judge-fc.py')], {
    env: { ...process.env, FAIJS_TRUTH_STEP: truthPath, FAIJS_CAND_STEP: stepPath },
    encoding: 'utf8',
    timeout: 180000,
  });
  // GOTCHA：freecadcmd 把横幅打在 stderr，且可能出现在 JSON 之后；标记行必须
  // 按行截取（`[^\n]*`），slice 到末尾会把横幅吞进 JSON。
  const txt = `${r.stdout ?? ''}\n${r.stderr ?? ''}`;
  const m = txt.match(/__PARITY__(\{[^\n]*\})/);
  if (!m) return { verdict: 'NO-JUDGE' };
  try { return JSON.parse(m[1]); } catch { return { verdict: 'BAD-JSON' }; }
}

const out = [];
for (const r of rows) {
  const stem = String(r.file).replace(/\.FCStd$/i, '');
  const stepName = (r.steps ?? [])[0];
  const cand = stepName ? join(BASE, stepName) : undefined;
  const truth = truthByStem.get(stem);
  const rec = { stem, ran: !!r.ran };
  if (cand && existsSync(cand) && truth && existsSync(join(TRUTH, truth))) {
    const j = judge(cand, join(TRUTH, truth));
    rec.verdict = j.verdict; rec.worst = j.worst; rec.solids_equal = j.solids_equal;
  } else {
    rec.verdict = 'N/A';
  }
  out.push(rec);
  console.log(JSON.stringify(rec));
}
writeFileSync(join(ROOT, 'out', '_abbase.jsonl'), out.map((r) => JSON.stringify(r)).join('\n') + '\n');
const tally = {};
for (const r of out) tally[r.verdict] = (tally[r.verdict] ?? 0) + 1;
console.log('__BASE_TALLY__' + JSON.stringify(tally));
