#!/usr/bin/env node
/**
 * faijs-freecad conformance runner.
 *
 * Reads the shared conformance case set from the faijs repo
 * (`../faijs/packages/tests/conformance` by default) and pushes every case
 * through faijs-freecad's own conversion pipeline:
 *
 *   analyzeFaijs → rehearse (转换期求值) → planFcstd (静态映射) → 发射/自检/打包
 *   (convertFaijsToFcstd)
 *
 * Status buckets (per project progress table):
 *   - passed : 转换成功产出 FCStd；`degraded` 标记账本里含 `computed`
 *              （Part::Feature 载体 + Shape 缓存，非原生参数化对象）的用例——
 *              属于临时降级，待升级为 native/composed 对象
 *   - failed : 前端解析 / 转换期求值 / 发射自检抛错
 *   - gap    : 显式 FcGapError（plan 未登记该 callee）—— TEMPORARY，必须解决
 *
 * Usage (run with tsx):
 *   npx tsx tools/conformance/run.ts [--filter <substr>] [--conformance <dir>]
 *        [--out tools/conformance/report.json] [--progress tools/conformance/PROGRESS.md]
 */
import { readFileSync, writeFileSync, readdirSync, existsSync, mkdirSync } from 'node:fs'
import { basename, dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'
import { convertFaijsToFcstd } from '../../src/to-fcstd/convert.js'
import { FcGapError } from '../../src/to-fcstd/ir.js'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '..', '..')

/** 机器无关的相对路径：仓内相对 REPO；仓外相对父目录（如 faijs/packages/tests/conformance），不写盘符。 */
function portablePath(p: string): string {
  const rel = relative(REPO, p)
  if (rel === '' || rel.startsWith('..')) {
    const sibling = relative(dirname(REPO), p)
    if (sibling && !sibling.startsWith('..')) return sibling.split(sep).join('/')
    return `<external>/${basename(p)}`
  }
  return rel.split(sep).join('/')
}
function gitHead(dir: string): string | null {
  try {
    const out = execFileSync('git', ['-C', dir, 'rev-parse', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
    return /^[0-9a-f]{40}$/.test(out) ? out : null
  } catch {
    return null
  }
}

function parseArgs(argv: string[]) {
  const out: Record<string, string | boolean> = {}
  for (let i = 0; i < argv.length; i++) {
    if (argv[i]!.startsWith('--')) {
      const k = argv[i]!.slice(2)
      const v = argv[i + 1] !== undefined && !argv[i + 1]!.startsWith('--') ? argv[++i] : true
      out[k] = v as string | boolean
    }
  }
  return out
}
const args = parseArgs(process.argv.slice(2))
const filter = typeof args.filter === 'string' ? args.filter : null
const CONF = resolve(typeof args.conformance === 'string' ? args.conformance : join(REPO, '..', 'faijs', 'packages', 'tests', 'conformance'))
const outPath = resolve(typeof args.out === 'string' ? args.out : join(HERE, 'report.json'))
const progressPath = resolve(typeof args.progress === 'string' ? args.progress : join(HERE, 'PROGRESS.md'))
const ASSETS = join(CONF, 'assets')
const FAIJS_ROOT = resolve(CONF, '..', '..', '..')
const DEFAULTS_FONT = join(FAIJS_ROOT, 'packages', 'core', 'src', 'assets', 'fonts', 'OpenSans-Regular.ttf')
if (!process.env.FAIJS_DEFAULT_FONT && existsSync(DEFAULTS_FONT)) process.env.FAIJS_DEFAULT_FONT = DEFAULTS_FONT
// Cases may use repo-relative asset paths (e.g. cad.importStep({ path })); run
// from the faijs repo root so every project's runner resolves them the same way.
process.chdir(FAIJS_ROOT)

const manifest = JSON.parse(readFileSync(join(CONF, 'manifest.json'), 'utf8')) as {
  faijsVersion: string
  ops: string[]
}

/** Conformance assets exposed through convertFaijsToFcstd({ assets }) (name → bytes). */
const assetsBytes: Record<string, Uint8Array> = {}
if (existsSync(ASSETS)) {
  for (const f of readdirSync(ASSETS)) {
    const p = join(ASSETS, f)
    try { assetsBytes[f] = new Uint8Array(readFileSync(p)) } catch { /* ignore dirs */ }
  }
}
const convertOpts = {
  params: {}, assets: assetsBytes, created: '2026-12-20T00:00:00.000Z',
  // 与 faijs core conformance runner 对齐的宿主注册自定义库表（registered-lib 用例）。
  libs: { mylib: { inc: (x: number) => x + 1 } },
}

function collectCodes(err: any): string[] {
  const codes = new Set<string>()
  const add = (c: any) => { if (typeof c === 'string' && /^[A-Z][A-Z0-9_]+$/.test(c)) codes.add(c) }
  if (err && typeof err === 'object') {
    add(err.code); add(err.ruleId); add(err.errorCode)
    for (const m of String(err.message ?? '').matchAll(/\b(?:E|SEC)_[A-Z0-9_]+/g)) add(m[0])
  }
  return [...codes]
}
function brief(err: any): string {
  const msg = String(err?.message ?? err ?? '').replace(/\s+/g, ' ').trim()
  return msg.length > 240 ? msg.slice(0, 239) + '…' : msg
}
function countDispositions(entries: Array<{ disposition?: string }>): Record<string, number> {
  const out: Record<string, number> = {}
  for (const e of entries) out[e.disposition ?? '?'] = (out[e.disposition ?? '?'] ?? 0) + 1
  return out
}

type Outcome = {
  ok: boolean
  isGap: boolean
  gaps?: Array<{ callee?: string; reason?: string; statementId?: string }>
  detail: string
  codes: string[]
  dispositions?: Record<string, number>
}
async function runConvert(code: string): Promise<Outcome> {
  try {
    const res = await convertFaijsToFcstd(code, convertOpts as any)
    const dispositions = countDispositions(res.ledger.entries as any)
    return { ok: true, isGap: false, detail: '', codes: [], dispositions }
  } catch (e: any) {
    if (e instanceof FcGapError || e?.name === 'FcGapError') {
      const gaps = Array.isArray(e.gaps) ? e.gaps : []
      return { ok: false, isGap: true, gaps, detail: gaps.map((g: any) => `${g.callee ?? '?'}:${g.reason ?? '?'}`).join('; ') || brief(e), codes: [] }
    }
    const msg = brief(e)
    // 只认结构化判定：显式 FcGapError（含 convert 在静态阶段判定的命名空间/资产 gap）。
    // 不再对报错英文文案做正则匹配——文案一改分类就失效，也会把真 bug 洗成 gap。
    return { ok: false, isGap: false, detail: msg, codes: collectCodes(e) }
  }
}

// ── ops ──────────────────────────────────────────────────────────────────────
const opsItems: any[] = []
for (const name of manifest.ops) {
  if (filter && !name.includes(filter) && !`ops/${name}`.includes(filter)) continue
  const file = join(CONF, 'cases', 'ops', `${name}.faijs`)
  const t0 = Date.now()
  if (!existsSync(file)) {
    opsItems.push({ id: `ops/${name}`, name, status: 'failed', detail: 'missing case file' })
    continue
  }
  const code = readFileSync(file, 'utf8')
  const r = await runConvert(code)
  if (r.ok) {
    const degraded = (r.dispositions?.computed ?? 0) > 0
    opsItems.push({ id: `ops/${name}`, name, status: 'passed', detail: '', degraded, dispositions: r.dispositions, ms: Date.now() - t0 })
  } else if (r.isGap) {
    opsItems.push({ id: `ops/${name}`, name, status: 'gap', detail: r.detail, gaps: r.gaps, ms: Date.now() - t0 })
  } else {
    opsItems.push({ id: `ops/${name}`, name, status: 'failed', detail: r.detail, codes: r.codes, ms: Date.now() - t0 })
  }
  const last = opsItems[opsItems.length - 1]
  if (!args.quiet) console.log(`${last.status.toUpperCase()} ops/${name}${last.detail ? ' :: ' + last.detail : ''}`)
}

// ── syntax ───────────────────────────────────────────────────────────────────
const synDir = join(CONF, 'cases', 'syntax')
const synIds = existsSync(synDir)
  ? readdirSync(synDir)
    .filter((f) => /\.(?:faijs|fai\.js)$/.test(f))
    .map((f) => f.replace(/\.(?:faijs|fai\.js)$/, ''))
    .sort()
  : []
const syntaxItems: any[] = []
for (const id of synIds) {
  if (filter && !id.includes(filter)) continue
  const meta = JSON.parse(readFileSync(join(synDir, `${id}.json`), 'utf8'))
  const file = join(synDir, `${id}.faijs`)
  const code = readFileSync(file, 'utf8')
  const t0 = Date.now()
  const SUPPORTED_REQUIRES = new Set(['registered-lib'])
  const unsupportedReq = (meta.requires ?? []).find((r: string) => !SUPPORTED_REQUIRES.has(r))
  if (unsupportedReq) {
    syntaxItems.push({ id: `syntax/${id}`, id0: id, feature: meta.feature, kind: meta.kind, doc: meta.doc, status: 'gap', detail: `requires ${unsupportedReq}`, expect: meta.expect, ms: Date.now() - t0 })
    if (!args.quiet) console.log(`GAP syntax/${id}`)
    continue
  }
  const r = await runConvert(code)
  // Syntax cases are judged on language acceptance/rejection: a converter
  // FcGapError means the script was accepted by frontend + rehearsal.
  const rejected = !r.ok && !r.isGap
  let status = 'passed'
  let detail = ''
  if (meta.expect.rejected) {
    if (!rejected) {
      status = 'failed'
      detail = r.ok
        ? `expected rejection (${(meta.expect.codes ?? []).join('|') || 'any diagnostic'}) but script was converted`
        : `expected rejection (${(meta.expect.codes ?? []).join('|') || 'any diagnostic'}) but script was accepted by frontend/rehearsal (converter gap: ${r.detail})`
    } else if (meta.expect.codes && meta.expect.codes.length > 0 && !meta.expect.codes.some((c: string) => r.codes.includes(c))) {
      status = 'failed'
      detail = `expected ${meta.expect.codes.join('|')} but got ${r.codes.join('|') || '(no code)'} — ${r.detail}`
    } else {
      detail = r.codes.join('|')
    }
  } else if (!r.ok) {
    if (r.isGap) {
      status = 'gap'
      detail = r.detail
    } else {
      status = 'failed'
      detail = r.detail
    }
  } else {
    const degraded = (r.dispositions?.computed ?? 0) > 0
    if (degraded) detail = 'degraded:computed'
  }
  syntaxItems.push({ id: `syntax/${id}`, id0: id, feature: meta.feature, kind: meta.kind, doc: meta.doc, status, detail, expect: meta.expect, ms: Date.now() - t0 })
  if (!args.quiet) console.log(`${status.toUpperCase()} syntax/${id}${status === 'passed' ? '' : ' :: ' + detail}`)
}

// ── report ───────────────────────────────────────────────────────────────────
const countBy = (items: any[]) => ({
  total: items.length,
  passed: items.filter((i) => i.status === 'passed').length,
  failed: items.filter((i) => i.status === 'failed').length,
  gap: items.filter((i) => i.status === 'gap').length,
})
const opsSummary = countBy(opsItems)
const syntaxSummary = countBy(syntaxItems)
const totalSummary = {
  total: opsSummary.total + syntaxSummary.total,
  passed: opsSummary.passed + syntaxSummary.passed,
  failed: opsSummary.failed + syntaxSummary.failed,
  gap: opsSummary.gap + syntaxSummary.gap,
}
const degradedOps = opsItems.filter((i) => i.status === 'passed' && i.degraded)
const conformanceRef = {
  dir: portablePath(CONF),
  faijsVersion: manifest.faijsVersion,
  // 用例集来自仓外 faijs 仓库：锁到具体 commit，避免兄弟仓漂移导致报告静默失真。
  faijsCommit: gitHead(FAIJS_ROOT),
}
const report = {
  project: 'faijs-freecad',
  faijsVersion: manifest.faijsVersion,
  generatedAt: new Date().toISOString(),
  conformance: conformanceRef,
  filter,
  environment: {
    assetsKeys: Object.keys(assetsBytes),
    font: process.env.FAIJS_DEFAULT_FONT ? basename(process.env.FAIJS_DEFAULT_FONT) : null,
    cwdPolicy: 'faijs-repo-root',
  },
  summary: { total: totalSummary, ops: opsSummary, syntax: syntaxSummary, degradedOps: degradedOps.length },
  ops: { summary: opsSummary, degraded: degradedOps.length, items: opsItems },
  syntax: { summary: syntaxSummary, items: syntaxItems },
}
mkdirSync(dirname(outPath), { recursive: true })
writeFileSync(outPath, JSON.stringify(report, null, 2) + '\n')

// ── progress markdown ────────────────────────────────────────────────────────
function mdTable(headers: string[], rows: any[][]) {
  const esc = (s: any) => String(s ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' ')
  return [
    `| ${headers.join(' | ')} |`,
    `| ${headers.map(() => '---').join(' | ')} |`,
    ...rows.map((r) => `| ${r.map(esc).join(' | ')} |`),
  ].join('\n')
}
const lines: string[] = []
lines.push(`# faijs-freecad conformance 进度表`)
lines.push('')
lines.push(`- 生成时间: ${report.generatedAt}`)
lines.push(`- 对应用例集: \`${conformanceRef.dir}\`（faijs ${conformanceRef.faijsVersion} conformance suite，faijs commit \`${conformanceRef.faijsCommit ?? 'unknown'}\`）`)
lines.push(`- 管线: faijs-freecad \`src/to-fcstd\`（analyzeFaijs → rehearse → planFcstd → convertFaijsToFcstd）`)
lines.push(`- 口径: **通过** = 转换成功产出 FCStd；**失败** = 任一阶段抛错；**暂时 gap** = 显式 \`FcGapError\`（plan 未登记 callee）。gap 只是暂时状态，必须解决，不能当作合法终态。`)
lines.push(`- 另注: 通过但账本含 \`computed\`（Part::Feature 载体 + Shape 缓存，非原生参数化对象）降级的 ops 共 ${degradedOps.length} 个，单列在「降级待升级」一节——同样需要逐步升级为原生/组合对象。`)
lines.push('')
lines.push(`## 总览`)
lines.push('')
lines.push(mdTable(['集合', '总数', '已通过', '失败', '暂时 gap'], [
  ['ops (204 API 最小案例)', opsSummary.total, opsSummary.passed, opsSummary.failed, opsSummary.gap],
  ['syntax (语法特性正/负向)', syntaxSummary.total, syntaxSummary.passed, syntaxSummary.failed, syntaxSummary.gap],
  ['合计', totalSummary.total, totalSummary.passed, totalSummary.failed, totalSummary.gap],
]))
lines.push('')
const opsFailed = opsItems.filter((i) => i.status === 'failed')
const opsGap = opsItems.filter((i) => i.status === 'gap')
const opsPassed = opsItems.filter((i) => i.status === 'passed')
lines.push(`## ops 失败（${opsFailed.length}）`)
lines.push('')
if (opsFailed.length === 0) lines.push('无。')
else lines.push(mdTable(['用例', '诊断'], opsFailed.map((i) => [i.id, i.detail])))
lines.push('')
lines.push(`## ops 暂时 gap（${opsGap.length}，必须解决）`)
lines.push('')
if (opsGap.length === 0) lines.push('无。')
else lines.push(mdTable(['用例', 'FcGapError（callee:reason）'], opsGap.map((i) => [i.id, i.detail])))
lines.push('')
lines.push(`## ops 已通过（${opsPassed.length}）`)
lines.push('')
lines.push(mdTable(['API', '结果', '账本 disposition 分布', '备注'], opsPassed.map((i) => [
  i.name, '通过', JSON.stringify(i.dispositions ?? {}), i.degraded ? '降级：computed，待升级' : '',
])))
lines.push('')
lines.push(`## 降级待升级（computed，${degradedOps.length}）`)
lines.push('')
if (degradedOps.length === 0) lines.push('无。')
else lines.push(mdTable(['API', 'dispositions'], degradedOps.map((i) => [i.name, JSON.stringify(i.dispositions ?? {})])))
lines.push('')
const synFailed = syntaxItems.filter((i) => i.status === 'failed')
const synGap = syntaxItems.filter((i) => i.status === 'gap')
const synPassed = syntaxItems.filter((i) => i.status === 'passed')
lines.push(`## syntax 失败（${synFailed.length}）`)
lines.push('')
if (synFailed.length === 0) lines.push('无。')
else lines.push(mdTable(['用例', '特性', '期望', '诊断'], synFailed.map((i) => [
  i.id, i.feature, i.expect?.rejected ? `拒绝 ${(i.expect.codes ?? []).join('|') || '(任意诊断)'}` : '接受并执行', i.detail,
])))
lines.push('')
lines.push(`## syntax 暂时 gap（${synGap.length}，必须解决）`)
lines.push('')
if (synGap.length === 0) lines.push('无。')
else lines.push(mdTable(['用例', '特性', '诊断'], synGap.map((i) => [i.id, i.feature, i.detail])))
lines.push('')
lines.push(`## syntax 已通过（${synPassed.length}）`)
lines.push('')
lines.push(mdTable(['用例', '类型', '特性', '契约出处', '备注'], synPassed.map((i) => [
  i.id, i.kind === 'positive' ? '正向' : '负向', i.feature, i.doc, i.detail,
])))
lines.push('')
mkdirSync(dirname(progressPath), { recursive: true })
writeFileSync(progressPath, lines.join('\n'))

console.log(`\n== faijs-freecad: total=${totalSummary.total} pass=${totalSummary.passed} fail=${totalSummary.failed} gap=${totalSummary.gap} degradedOps=${degradedOps.length}`)
console.log(`report: ${outPath}`)
console.log(`progress: ${progressPath}`)
process.exitCode = totalSummary.failed + totalSummary.gap > 0 ? 1 : 0