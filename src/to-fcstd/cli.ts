#!/usr/bin/env node
/**
 * CLI：faijs → FCStd 自动转换。
 *
 * 用法：
 *   faijs-freecad-to-fcstd <input.faijs> [more.faijs ...] [-o <out.FCStd> | --out-dir <dir>]
 *     [--params k=v,k2=2.5] [--lift-body] [--verify-freecad] [--report report.json] [--assets <dir>]
 *
 * 任何未映射/不可表达语句 → 打印 gap 明细、退出码 1、不产生输出文件（S-A：无 --allow-frozen 兜底）。
 * 批量模式逐一转换，单个失败不阻断其它文件，最终有任一失败则 exit 1。
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { convertFaijsToFcstd, type ConvertToFcstdResult } from './convert.js';
import { ledgerCoverage, formatCoverage, type DispositionCounts, type CoverageReport } from './coverage.js';
import { FcGapError } from './ir.js';
import type { AssetBytesMap } from './rehearse.js';
import { verifyWithFreeCad } from './verify.js';

interface CliArgs {
  inputs: string[];
  out?: string;
  outDir?: string;
  params: Record<string, number | string | boolean>;
  liftBody: boolean;
  verifyFreeCad: boolean;
  report?: string;
  assetsDir?: string;
}

function parseArgs(argv: string[]): CliArgs {
  const args: CliArgs = { inputs: [], params: {}, liftBody: false, verifyFreeCad: false };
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
    } else if (a === '--lift-body') {
      args.liftBody = true;
    } else if (a === '--verify-freecad') {
      args.verifyFreeCad = true;
    } else if (a === '--report') {
      args.report = argv[++i];
    } else if (a === '--assets') {
      args.assetsDir = argv[++i];
    } else if (a === '-h' || a === '--help') {
      console.log('usage: faijs-freecad-to-fcstd <input.faijs> [more...] [-o <out.FCStd> | --out-dir <dir>] [--params k=v,...] [--lift-body] [--verify-freecad] [--report report.json] [--assets <dir>]');
      process.exit(0);
    } else if (!a.startsWith('-')) {
      args.inputs.push(a);
    } else {
      throw new Error(`unknown argument: ${a}`);
    }
  }
  if (args.inputs.length === 0) throw new Error('missing input .faijs path');
  if (args.out && args.inputs.length > 1) throw new Error('-o/--out cannot be used with multiple inputs; use --out-dir');
  if (args.out && args.outDir) throw new Error('-o/--out and --out-dir are mutually exclusive');
  return args;
}

interface VerifyRecord {
  ran: boolean;
  ok: boolean;
  problems: string[];
}

interface BatchEntry {
  input: string;
  out?: string;
  ok: boolean;
  counts?: DispositionCounts;
  coverage?: CoverageReport;
  verify?: VerifyRecord;
  gaps?: { statementId: string; callee: string; reason: string }[];
  error?: string;
}

function ledgerCounts(res: ConvertToFcstdResult): { counts: DispositionCounts; coverage: CoverageReport } {
  const coverage = ledgerCoverage(res.ledger);
  return { counts: coverage.counts, coverage };
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const assets: AssetBytesMap = {};
  if (args.assetsDir) {
    const dir = resolve(args.assetsDir);
    if (!existsSync(dir)) throw new Error(`assets directory not found: ${dir}`);
    for (const name of readdirSync(dir)) {
      if (!/\.(?:brp|brep|step|stp)$/i.test(name)) continue;
      assets[name] = new Uint8Array(readFileSync(join(dir, name)));
    }
  }
  const batch = args.inputs.length > 1;
  const results: BatchEntry[] = [];
  let singleLedger: unknown;
  for (const input of args.inputs) {
    // Strip the script suffix (`model/*.faijs` since the 0.53.x container contract;
    // the legacy `.fai.js` spelling is still accepted so older checkouts convert).
    const base = input.split(/[\\/]/).pop()!.replace(/\.faijs$/i, '').replace(/\.fai\.js$/i, '').replace(/\.js$/i, '');
    const outPath = args.out ?? join(args.outDir ?? dirname(input), `${base}.FCStd`);
    let verifyRecord: VerifyRecord | undefined;
    try {
      const code = readFileSync(input, 'utf8');
      const res = await convertFaijsToFcstd(code, {
        params: args.params,
        liftBody: args.liftBody,
        label: base,
        assets,
      });
      const { counts, coverage } = ledgerCounts(res);
      if (args.verifyFreeCad) {
        const v = await verifyWithFreeCad(res.bytes, res.expected);
        verifyRecord = { ran: v.ran, ok: v.ok, problems: v.problems };
        if (v.ran && !v.ok) {
          throw new Error(`freecad recompute verification failed:\n  - ${v.problems.join('\n  - ')}`);
        }
        if (!v.ran) console.error('warning: freecadcmd not found; skipped --verify-freecad');
      }
      if (args.outDir && !existsSync(args.outDir)) mkdirSync(args.outDir, { recursive: true });
      writeFileSync(outPath, res.bytes);
      if (!batch) {
        singleLedger = {
          ...res.ledger,
          coverage,
          ...(verifyRecord ? { verify: verifyRecord, freecadConsistencyRate: verifyRecord.ran ? (verifyRecord.ok ? 1 : 0) : null } : {}),
        };
      }
      results.push({
        input, out: outPath, ok: true, counts, coverage,
        ...(verifyRecord ? { verify: verifyRecord } : {}),
      });
      console.log(`wrote ${outPath}: ${res.model.nodes.length} object(s) — ${formatCoverage(coverage)}`);
    } catch (e) {
      if (e instanceof FcGapError) {
        console.error(`conversion refused: ${e.gaps.length} gap(s) (S-A strict mode; no allow-frozen fallback)`);
        for (const g of e.gaps) console.error(`  - ${g.statementId} ${g.callee}: ${g.reason}`);
        results.push({
          input, ok: false, gaps: e.gaps.map((g) => ({ statementId: g.statementId, callee: g.callee, reason: g.reason })),
          error: 'gap', ...(verifyRecord ? { verify: verifyRecord } : {}),
        });
      } else {
        const msg = e instanceof Error ? e.message : String(e);
        console.error(`conversion failed: ${msg}`);
        results.push({ input, ok: false, error: msg, ...(verifyRecord ? { verify: verifyRecord } : {}) });
      }
    }
  }
  const failed = results.filter((r) => !r.ok).length;
  const verified = results.filter((r) => r.verify?.ran);
  const consistencyRate = verified.length > 0
    ? verified.filter((r) => r.verify?.ok).length / verified.length
    : null;
  if (args.report) {
    const reportPath = resolve(args.report);
    if (!existsSync(dirname(reportPath))) mkdirSync(dirname(reportPath), { recursive: true });
    writeFileSync(reportPath, JSON.stringify(batch
      ? { total: results.length, succeeded: results.length - failed, failed, freecadConsistencyRate: consistencyRate, results }
      : singleLedger ?? results[0], null, 2));
  }
  if (batch) console.log(`batch: ${results.length - failed}/${results.length} succeeded, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

void main();