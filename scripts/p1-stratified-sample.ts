/**
 * P1 分层抽样器（方案 §8：全库按「顶层目录 × 特征密度」分层抽样）。
 *
 * 为什么存在：既有 `purity-census.mjs` 的默认抽样是**均匀步长**（排序后等距取点），
 * 对语料头部切片偏差没有防御——方案 §0 已明确「前 200 件集中在复杂装配目录，不代表
 * 全库」。本脚本产出**确定性分层样本清单**，交给 `purity-census.mjs --only` 消费，
 * 让基线报告的每一行数字都能追溯到抽样框。
 *
 * 分层维度：
 *   - 第一维：语料**顶层目录**（18 个，如 Mechanical Parts / Electronics Parts …）；
 *   - 第二维：**结构密度档**。密度代理 = zip 内 `.brp` 条目总数（持久化形状落盘份数）。
 *     注意语料混用两种约定：旧版 FreeCAD 写 `PartShape*.brp`，新版写 `<Name>.Shape.brp`
 *     （实测 Mechanical Parts 多为前者、Architectural Parts 多为后者），故按扩展名合计。
 *     用中央目录计数、不解压任何成员，全库秒级完成。代理的局限（不等于语义特征数、
 *     草图内部形状也计一份）在帧声明里如实写出。
 *
 * 配额：按层大小比例分配，每层保底 1；余数按最大小数余数法（确定性）补齐。
 * 层内取点：排序后等步长（与 purity-census 的 stride 口径一致，可复现）。
 *
 * 用法：
 *   node node_modules/tsx/dist/cli.mjs scripts/p1-stratified-sample.ts \
 *     [--corpus <dir>] [--n <总样本>] [--out <list.txt>] [--frame <frame.json>]
 *
 * 语料根优先读 `FAIJS_FCSTD_CORPUS`（见 src/corpus-root.ts 约定），其次 `../../FreeCAD-library`。
 */
import { existsSync, readFileSync, readdirSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, '..');

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const CORPUS = resolve(arg('--corpus') ?? process.env.FAIJS_FCSTD_CORPUS ?? join(repoRoot, '..', '..', 'FreeCAD-library'));
const N = arg('--n') ? Number(arg('--n')) : 300;
const OUT = resolve(arg('--out') ?? join(repoRoot, 'out', 'p1-stratified-sample.txt'));
const FRAME = resolve(arg('--frame') ?? join(repoRoot, 'out', 'p1-sampling-frame.json'));

// ---------------------------------------------------------------------------
// ZIP 中央目录解析（只读文件头，不解压成员）
// ---------------------------------------------------------------------------

/** 从 zip Buffer 中读出全部条目名；失败返回 null（非 zip / 损坏）。 */
export function zipEntryNames(buf: Buffer): string[] | null {
  // EOCD 签名 0x06054b50，位于文件尾部（含可选注释，最长 65557 字节窗口）。
  const minStart = Math.max(0, buf.length - 65557);
  let eocd = -1;
  for (let i = buf.length - 22; i >= minStart; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) return null;
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16); // central directory offset
  const names: string[] = [];
  for (let n = 0; n < count; n++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) return null;
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    names.push(buf.toString('utf8', p + 46, p + 46 + nameLen));
    p += 46 + nameLen + extraLen + commentLen;
  }
  return names;
}

// ---------------------------------------------------------------------------
// 枚举 + 密度
// ---------------------------------------------------------------------------

interface Item {
  rel: string;          // 语料相对路径，`/` 分隔
  topDir: string;       // 第一维：顶层目录
  shapes: number;       // 结构密度代理：`*.Shape.brp` 条目数
  entries: number;      // 总条目数（辅助信息）
}

function walk(dir: string, prefix: string, out: Item[]): void {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const rel = prefix === '' ? e.name : `${prefix}/${e.name}`;
    if (e.isDirectory()) walk(join(dir, e.name), rel, out);
    else if (/\.fcstd$/i.test(e.name) && !/\.fcstd1$/i.test(e.name)) {
      const abs = join(dir, e.name);
      let shapes = 0;
      let entries = 0;
      try {
        const names = zipEntryNames(readFileSync(abs));
        if (names) {
          entries = names.length;
          shapes = names.filter((s) => /\.brp$/i.test(s)).length;
        }
      } catch { /* 读失败按 0 计，帧里如实记录 */ }
      out.push({ rel, topDir: rel.split('/')[0], shapes, entries });
    }
  }
}

const items: Item[] = [];
walk(CORPUS, '', items);
items.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));

if (items.length === 0) {
  console.error(`no .FCStd under ${CORPUS}`);
  process.exit(2);
}

// 三分位阈值（按 shapes 升序取 1/3、2/3 分位）。
const sortedShapes = items.map((i) => i.shapes).sort((a, b) => a - b);
const q = (f: number) => sortedShapes[Math.min(sortedShapes.length - 1, Math.floor(f * (sortedShapes.length - 1)))];
const t1 = q(1 / 3);
const t2 = q(2 / 3);
function tier(shapes: number): 'T1' | 'T2' | 'T3' {
  return shapes <= t1 ? 'T1' : shapes <= t2 ? 'T2' : 'T3';
}

// ---------------------------------------------------------------------------
// 分层 + 配额
// ---------------------------------------------------------------------------

interface Stratum {
  key: string;
  topDir: string;
  tier: 'T1' | 'T2' | 'T3';
  size: number;
  quota: number;
  picked: string[];
}

const byKey = new Map<string, Stratum>();
for (const it of items) {
  const key = `${it.topDir}||${tier(it.shapes)}`;
  let s = byKey.get(key);
  if (!s) {
    s = { key, topDir: it.topDir, tier: tier(it.shapes), size: 0, quota: 0, picked: [] };
    byKey.set(key, s);
  }
  s.size++;
}

// 比例分配 + 每层保底 1；余数按最大小数余数补齐（确定性）。
const strata = [...byKey.values()].sort((a, b) => (a.key < b.key ? -1 : 1));
let assigned = 0;
for (const s of strata) {
  s.quota = Math.max(1, Math.floor(N * s.size / items.length));
  assigned += s.quota;
}
// 保底可能超发，先从超额层里按比例收回；不足再补。
while (assigned > N) {
  // 找 quota 最大且 size 占比最小的层收 1（确定性：key 逆序打破平局）
  const cand = strata.filter((s) => s.quota > 1).sort((a, b) => (b.quota - a.quota) || (a.key < b.key ? 1 : -1))[0];
  if (!cand) break;
  cand.quota--;
  assigned--;
}
while (assigned < N) {
  // 按小数余数从大到小补（余数相同按 key 序）
  const cand = strata
    .map((s) => {
      const exact = N * s.size / items.length;
      return { s, frac: exact - Math.floor(exact) };
    })
    .sort((a, b) => (b.frac - a.frac) || (a.s.key < b.s.key ? -1 : 1))[0].s;
  cand.quota++;
  assigned++;
}

for (const s of strata) {
  const pool = items.filter((i) => `${i.topDir}||${tier(i.shapes)}` === s.key);
  const stride = Math.max(1, Math.floor(pool.length / s.quota));
  for (let i = 0; i * stride < pool.length && s.picked.length < s.quota; i++) {
    s.picked.push(pool[i * stride].rel);
  }
  // 保底/收尾：若步长取点不足 quota，从尾部顺序补齐。
  for (const rel of pool.map((i) => i.rel)) {
    if (s.picked.length >= s.quota) break;
    if (!s.picked.includes(rel)) s.picked.push(rel);
  }
}

const picked = strata.flatMap((s) => s.picked).sort();
mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, `${picked.join('\n')}\n`, 'utf8');

// 逐样本点声明：层归属 + 层大小 + 配额。基线报告用它做 Horvitz–Thompson
// 全库外推（小目录保底 1 会高估其权重，必须按 1/π 加权而非直接报样本率）。
const itemByRel = new Map(items.map((i) => [i.rel, i] as const));
const sampleDetail = picked.map((rel) => {
  const it = itemByRel.get(rel);
  if (!it) throw new Error(`picked rel missing from enumeration: ${rel}`);
  const t = tier(it.shapes);
  const s = byKey.get(`${it.topDir}||${t}`);
  if (!s) throw new Error(`stratum missing for ${rel}`);
  return { rel, topDir: it.topDir, tier: t, density: it.shapes, stratum: s.key, stratumSize: s.size, quota: s.quota };
});

const frame = {
  corpus: CORPUS,
  generatedBy: 'scripts/p1-stratified-sample.ts',
  totalFiles: items.length,
  requestedSample: N,
  picked: picked.length,
  densityProxy: {
    signal: 'zip entries ending in .brp (central-directory count, no decompression)',
    terciles: { t1, t2 },
    caveat: '代理计数含草图等所有持久化形状，不等于语义特征数；仅用于分层，不用于结论',
  },
  strata: strata.map((s) => ({ stratum: s.key, topDir: s.topDir, tier: s.tier, size: s.size, quota: s.quota, picked: s.picked.length })),
  sampleDetail,
};
writeFileSync(FRAME, `${JSON.stringify(frame, null, 2)}\n`, 'utf8');

console.log(JSON.stringify({ corpus: CORPUS, totalFiles: items.length, requestedSample: N, picked: picked.length, strata: strata.length, list: OUT, frame: FRAME }));
