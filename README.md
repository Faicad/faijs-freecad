# @faicad/faijs-freecad

FCStd reader and .faijs conversion pipeline for [faijs](https://www.npmjs.com/package/@faicad/faijs) — unpack, sketch parse/solve, feature translate, batch CLI.

## 语料与进度口径

**基准语料是本仓 `fixtures/`**（用户裁决 2026-12-21）：所有测试案例来自 `fixtures/`，
进度参考只看 `fixtures/`。批量转换/判定入口直接指向 `fixtures/bench`（130 个 `.FCStd`），
不再引用任何仓外转换工程目录：

```
node node_modules/tsx/dist/cli.mjs scripts/bench-sweep.ts --dir fixtures/bench --out out/bench-v17
node node_modules/tsx/dist/cli.mjs scripts/p1-parity-judge.ts \
  --truth <truthDir> --run <runDir> --out out/bench-v17-parity.jsonl
```

基线报告见 [docs/analysis/2026-12-21-bench-parity.md](docs/analysis/2026-12-21-bench-parity.md)
（v17：converted 130 / ran 130，MATCH 118 / NEAR 3 / MISMATCH 9）。

`fixtures/library/` 是库语料取样（供 `src/*.e2e.test.ts` 等按相对路径取样的用例使用）。
**本项目所有 fcstd 文件自包含入仓**（用户裁决 2026-12-23）：e2e 引用的样本已复制进
`fixtures/library/`（保持库内相对路径），`src/corpus-root.ts` 默认解析到该目录；
环境变量 `FAIJS_FCSTD_CORPUS`（兼容旧别名 `FAIJS_CORPUS`）可覆盖为外部语料。
缺失时这些 e2e 静默 skip 而不是 fail（`existsSync` 判定）。

`fixtures/taperedballnose.fcstd` 是 `cli-smoke` / `container-open` 两个 e2e 的自带样本
（自包含，随仓走），这两个 suite 在任何机器上都会真实执行，不依赖语料变量。

## 测量门

`scripts/rebased-sweep.ts --only <rels.txt>` 仍可用于库语料的分层抽样测量；`--only`
是相对语料根的路径清单。bench 口径则用上面的 `bench-sweep.ts`。

## dist 纪律

本仓 `dist` 由 `npm run build` + `npm pack` 产出。只改 `src` 不 rebuild，直转验证
**不算数**。

## License

LicenseRef-MITNC-1.1 (MIT + No Capture) — see [LICENSE](LICENSE) and [NOTICE](NOTICE).
