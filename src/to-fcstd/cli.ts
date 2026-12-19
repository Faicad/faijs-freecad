#!/usr/bin/env node
/**
 * CLI：faijs → FCStd 自动转换。
 *
 * 用法：
 *   faijs-freecad-to-fcstd <input.fai.js> [more.fai.js ...] [-o <out.FCStd> | --out-dir <dir>]
 *     [--params k=v,k2=2.5] [--allow-frozen] [--verify-freecad] [--report report.json]
 *
 * 严格模式下任何未映射/不可表达语句 → 打印 gap 明细、退出码 1、（`--allow-frozen` 例外）
 * 不产生输出文件。批量模式逐一转换，单个失败不阻断其它文件，最终有任一失败则 exit 1。
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { convertFaijsToFcstd, type ConvertToFcstdResult } from './convert.js';
import { FcGapError } from './ir.js';
import type { AssetBytesMap } from './rehearse.js';
import { verifyWithFreeCad } from './verify.js';

interface CliArgs {
  inputs: string[];
  out?: string;
  outDir?: string;
  params: Record<string, number | string | boolean>;
  allowFrozen: boolean;
  liftBody: boolean;
  verifyFreeCad: boolean;
  report?: string;
  assetsDir?: string;
}

function parseArgs(argv: string[]): CliArgs {
  const args: CliArgs = { inputs: [], params: {}, allowFrozen: false, liftBody: false, verifyFreeCad: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === '-o' || a === '--out') {
      args.out = argv[++i];
    } else if (a === '--out-dir') {
      args.outDir = argv[++i];
    } else if (a === '--params') {
      const raw = argv[++i] ?? '';
      for (const pair of raw.split(',')) {
        const eq = pair.indexOf('=');
        if (eq <= 0) throw new Error(`invalid --params entry: ${pair}`);
        const k = pair.slice(0, eq).trim();
        const vs = pair.slice(eq + 1).trim();
        const n = Number(vs);
        args.params[k] = vs !== '' && Number.isFinite(n) ? n : vs === 'true' ? true : vs === 'false' ? false : vs;
      }
    } else if (a === '--allow-frozen') {
      args.allowFrozen = true;
    } else if (a === '--lift-body') {
      args.liftBody = true;
    } else if (a === '--verify-freecad') {
      args.verifyFreeCad = true;
    } else if (a === '--report') {
      args.report = argv[++i];
    } else if (a === '--assets') {
      args.assetsDir = argv[++i];
    } else if (a === '-h' || a === '--help') {
      console.log('usage: faijs-freecad-to-fcstd <input.fai.js> [more...] [-o <out.FCStd> | --out-dir <dir>] [--params k=v,...] [--allow-frozen] [--lift-body] [--verify-freecad] [--report report.json] [--assets <dir>]');
      process.exit(0);
    } else if (!a.startsWith('-')) {
      args.inputs.push(a);
    } else {
      throw new Error(`unknown argument: ${a}`);
    }
  }
  if (args.inputs.length === 0) throw new Error('missing input .fai.js path');
  if (args.out && args.inputs.length > 1) throw new Error('-o/--out cannot be used with multiple inputs; use --out-dir');
  if (args.out && args.outDir) throw new Error('-o/--out and --out-dir are mutually exclusive');
  return args;
}

interface BatchEntry {
  input: string;
  out?: string;
  ok: boolean;
  counts?: { native: number; rebuilt: number; frozen: number; datum: number; gap: number };
  gaps?: { statementId: string; callee: string; reason: string }[];
  error?: string;
}

function ledgerCounts(res: ConvertToFcstdResult): NonNullable<BatchEntry['counts']> {
  const counts = { native: 0, rebuilt: 0, frozen: 0, datum: 0, gap: 0 };
  for (const e of res.ledger.entries) {
    if (e.disposition === 'native' || e.disposition === 'rebuilt' || e.disposition === 'frozen' || e.disposition === 'datum' || e.disposition === 'gap') counts[e.disposition]++;
  }
  return counts;
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const assets: AssetBytesMap = {};
  if (args.assetsDir) {
    const dir = resolve(args.assetsDir);
    if (!existsSync(dir)) throw new Error(`assets directory not found: ${dir}`);
    for (const name of readdirSync(dir)) {
      if (!/\.(?:brp|brep)$/i.test(name)) continue;
      assets[basename(name).replace(/\.(?:brp|brep)$/i, '')] = new Uint8Array(readFileSync(join(dir, name)));
    }
  }
  const batch = args.inputs.length > 1;
  const results: BatchEntry[] = [];
  let singleLedger: unknown;
  for (const input of args.inputs) {
    const base = input.split(/[\\/]/).pop()!.replace(/\.fai\.js$/i, '').replace(/\.js$/i, '');
    const outPath = args.out ?? join(args.outDir ?? dirname(input), `${base}.FCStd`);
    try {
      const code = readFileSync(input, 'utf8');
      const res = await convertFaijsToFcstd(code, {
        params: args.params,
        allowFrozen: args.allowFrozen,
        liftBody: args.liftBody,
        label: base,
        assets,
      });
      const counts = ledgerCounts(res);
      if (args.verifyFreeCad) {
        const v = await verifyWithFreeCad(res.bytes, res.expected);
        if (v.ran && !v.ok) {
          throw new Error(`freecad recompute verification failed:\n  - ${v.problems.join('\n  - ')}`);
        }
        if (!v.ran) console.error('warning: freecadcmd not found; skipped --verify-freecad');
      }
      if (args.outDir && !existsSync(args.outDir)) mkdirSync(args.outDir, { recursive: true });
      writeFileSync(outPath, res.bytes);
      if (!batch) singleLedger = res.ledger;
      results.push({ input, out: outPath, ok: true, counts });
      console.log(`wrote ${outPath}: ${res.model.nodes.length} object(s) — native=${counts.native} rebuilt=${counts.rebuilt} frozen=${counts.frozen} gap=0`);
    } catch (e) {
      if (e instanceof FcGapError) {
        console.error(`conversion refused: ${e.gaps.length} gap(s) (strict mode; use --allow-frozen to freeze supported shapes)`);
        for (const g of e.gaps) console.error(`  - ${g.statementId} ${g.callee}: ${g.reason}`);
        results.push({ input, ok: false, gaps: e.gaps.map((g) => ({ statementId: g.statementId, callee: g.callee, reason: g.reason })), error: 'gap' });
      } else {
        const msg = e instanceof Error ? e.message : String(e);
        console.error(`conversion failed: ${msg}`);
        results.push({ input, ok: false, error: msg });
      }
    }
  }
  const failed = results.filter((r) => !r.ok).length;
  if (args.report) {
    const reportPath = resolve(args.report);
    if (!existsSync(dirname(reportPath))) mkdirSync(dirname(reportPath), { recursive: true });
    writeFileSync(reportPath, JSON.stringify(batch
      ? { total: results.length, succeeded: results.length - failed, failed, results }
      : singleLedger ?? results[0], null, 2));
  }
  if (batch) console.log(`batch: ${results.length - failed}/${results.length} succeeded, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

void main();