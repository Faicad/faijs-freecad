/**
 * 临时 A/B：用**当前工作区代码**对 fixtures/library 全量跑 convert+cliRun，再用
 * parity-judge-fc.py 对照 out/library-truth/steps/<stem>.step 判定，落 rows。
 *
 * 目的：证明 feature-translate 的支撑判据放宽（isSolidSupportTarget）+ Pocket
 * subtract 统一 fuzzyValue 在全库无 MATCH 退化。基线是同一判据下对
 * out/library-v11/steps/<stem>.step 的判定（旧代码产物）。
 */
import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = process.cwd();
const LIB = join(ROOT, 'fixtures', 'library');
const TRUTH = join(ROOT, 'out', 'library-truth', 'steps');
const OUT = join(ROOT, 'out', '_abctlall');
const ROWS = join(OUT, 'rows.jsonl');
const FREECADCMD = 'C:/Program Files/FreeCAD 1.1/bin/freecadcmd.exe';
const JOBS = 4;

mkdirSync(OUT, { recursive: true });

const truthByStem = new Map();
for (const line of readFileSync(join(ROOT, 'out', 'library-truth', 'truth.jsonl'), 'utf8').split('\n')) {
  if (!line.trim()) continue;
  const rec = JSON.parse(line);
  if (rec.ok && rec.step) truthByStem.set(String(rec.file).replace(/\.FCStd$/i, ''), rec.step);
}

const stems = readdirSync(LIB)
  .filter((f) => f.toLowerCase().endsWith('.fcstd'))
  .map((f) => f.replace(/\.FCStd$/i, ''))
  .sort();

function runConvert(abs, stem) {
  return new Promise((res) => {
    const child = spawn(process.execPath, [
      join(ROOT, 'node_modules', 'tsx', 'dist', 'cli.mjs'),
      join(ROOT, 'scripts', 'rebased-convert-one.ts'), abs, stem, OUT,
    ], { stdio: ['ignore', 'pipe', 'ignore'] });
    let out = '';
    const timer = setTimeout(() => { child.kill('SIGKILL'); res({ stem, converted: false, ran: false, convertError: 'TIMEOUT' }); }, 300000);
    child.stdout.on('data', (d) => { out += d.toString(); });
    child.on('close', () => {
      clearTimeout(timer);
      const at = out.lastIndexOf('__WORKER_ROW__');
      if (at >= 0) {
        try { res({ stem, ...JSON.parse(out.slice(at + 14)) }); return; } catch { /* fallthrough */ }
      }
      res({ stem, converted: false, ran: false, convertError: `exit ${child.exitCode}` });
    });
  });
}

function judge(stepPath, truthPath) {
  const r = spawnSync(FREECADCMD, [join(ROOT, 'scripts', 'parity-judge-fc.py')], {
    env: { ...process.env, FAIJS_TRUTH_STEP: truthPath, FAIJS_CAND_STEP: stepPath },
    encoding: 'utf8',
    timeout: 180000,
  });
  // GOTCHA：freecadcmd 横幅打在 stderr，可能出现在 JSON 之后；标记行按行截取。
  const txt = `${r.stdout ?? ''}\n${r.stderr ?? ''}`;
  const m = txt.match(/__PARITY__(\{[^\n]*\})/);
  if (!m) return { verdict: 'NO-JUDGE', raw: txt.slice(-200) };
  try { return JSON.parse(m[1]); } catch { return { verdict: 'BAD-JSON', raw: txt.slice(-200) }; }
}

const results = [];
let cursor = 0;
async function loop() {
  while (cursor < stems.length) {
    const stem = stems[cursor++];
    const abs = join(LIB, `${stem}.FCStd`);
    const row = { stem };
    const conv = await runConvert(abs, stem);
    row.converted = conv.converted;
    row.ran = conv.ran;
    row.convertError = conv.convertError;
    row.runError = conv.runError;
    const cand = join(OUT, `${stem}.step`);
    const truth = truthByStem.has(stem) ? join(TRUTH, truthByStem.get(stem)) : undefined;
    if (conv.ran && existsSync(cand) && existsSync(truth)) {
      const j = judge(cand, truth);
      row.verdict = j.verdict;
      row.worst = j.worst;
      row.solids_equal = j.solids_equal;
      row.channel = j.channel;
    } else {
      row.verdict = truth ? 'NO-CAND' : 'NO-TRUTH';
    }
    results.push(row);
    console.log(JSON.stringify(row));
  }
}
await Promise.all(Array.from({ length: JOBS }, loop));
writeFileSync(ROWS, results.map((r) => JSON.stringify(r)).join('\n') + '\n');
const tally = {};
for (const r of results) tally[r.verdict] = (tally[r.verdict] ?? 0) + 1;
console.log('__AB_TALLY__' + JSON.stringify(tally));
void appendFileSync; void readFileSync;

