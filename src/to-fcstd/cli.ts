#!/usr/bin/env node
/**
 * CLI：faijs → FCStd 自动转换。
 *
 * 用法：
 *   faijs-freecad-to-fcstd <input.fai.js> -o <out.FCStd>
 *     [--params k=v,k2=2.5] [--allow-frozen] [--verify-freecad] [--report report.json]
 *
 * 严格模式下任何未映射/不可表达语句 → 打印 gap 明细、退出码 1、（`--allow-frozen` 例外）
 * 不产生输出文件。
 */
import { readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { convertFaijsToFcstd } from './convert.js';
import { FcGapError } from './ir.js';
import { verifyWithFreeCad } from './verify.js';

interface CliArgs {
  input: string;
  out?: string;
  params: Record<string, number | string | boolean>;
  allowFrozen: boolean;
  verifyFreeCad: boolean;
  report?: string;
}

function parseArgs(argv: string[]): CliArgs {
  const args: CliArgs = { input: '', params: {}, allowFrozen: false, verifyFreeCad: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === '-o' || a === '--out') {
      args.out = argv[++i];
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
    } else if (a === '--verify-freecad') {
      args.verifyFreeCad = true;
    } else if (a === '--report') {
      args.report = argv[++i];
    } else if (a === '-h' || a === '--help') {
      console.log('usage: faijs-freecad-to-fcstd <input.fai.js> -o <out.FCStd> [--params k=v,...] [--allow-frozen] [--verify-freecad] [--report report.json]');
      process.exit(0);
    } else if (!a.startsWith('-') && !args.input) {
      args.input = a;
    } else {
      throw new Error(`unknown argument: ${a}`);
    }
  }
  if (!args.input) throw new Error('missing input .fai.js path');
  if (!args.out) args.out = args.input.replace(/\.fai\.js$/i, '').replace(/\.js$/i, '') + '.FCStd';
  return args;
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const outPath = args.out!;
  const code = readFileSync(args.input, 'utf8');
  try {
    const res = await convertFaijsToFcstd(code, {
      params: args.params,
      allowFrozen: args.allowFrozen,
      label: args.input.split(/[\\/]/).pop()!.replace(/\.fai\.js$/i, ''),
    });
    const counts = { native: 0, rebuilt: 0, frozen: 0, datum: 0, gap: 0 };
    for (const e of res.ledger.entries) {
      if (e.disposition === 'native' || e.disposition === 'rebuilt' || e.disposition === 'frozen' || e.disposition === 'datum' || e.disposition === 'gap') counts[e.disposition]++;
    }
    if (args.verifyFreeCad) {
      const v = await verifyWithFreeCad(res.bytes, res.expected);
      if (v.ran && !v.ok) {
        try { unlinkSync(outPath); } catch { /* ignore */ }
        console.error(`freecad recompute verification failed:\n  - ${v.problems.join('\n  - ')}`);
        process.exit(1);
      }
      if (!v.ran) console.error('warning: freecadcmd not found; skipped --verify-freecad');
    }
    writeFileSync(outPath, res.bytes);
    if (args.report) writeFileSync(args.report, JSON.stringify(res.ledger, null, 2));
    console.log(`wrote ${outPath}: ${res.model.nodes.length} object(s) — native=${counts.native} rebuilt=${counts.rebuilt} frozen=${counts.frozen} gap=0`);
  } catch (e) {
    if (e instanceof FcGapError) {
      console.error(`conversion refused: ${e.gaps.length} gap(s) (strict mode; use --allow-frozen to freeze supported shapes)`);
      for (const g of e.gaps) console.error(`  - ${g.statementId} ${g.callee}: ${g.reason}`);
      process.exit(1);
    }
    console.error(`conversion failed: ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  }
}

void main();