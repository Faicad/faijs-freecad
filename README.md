# @faicad/faijs-freecad

FCStd reader and .fai.js conversion pipeline for [faijs](https://www.npmjs.com/package/@faicad/faijs) — unpack, sketch parse/solve, feature translate, batch CLI.

## 外部依赖（仓外兄弟目录，不在本仓内）

本仓 2026-10-05 从 faijs monorepo 拆出为独立 git 仓。语料与转换工程**刻意留在本仓之外**，路径按 `D:\Faicad\` 下的同级目录解析：

| 用途 | 路径 | 被谁消费 |
| --- | --- | --- |
| FCStd 语料（3,201 个 `.FCStd`） | `D:\Faicad\FreeCAD-library` | `src/*.e2e.test.ts`、`scripts/rebased-sweep.ts` |
| 转换工程（`run-sweep` / `step-invariants.py` / `parity-judge.py` / truth） | `D:\Faicad\fcstd-port` | `state/manifest.jsonl`（rel → product stem 映射）、`test/FreeCAD/fixtures` |
| faijs monorepo（core + 历史文档 / `.agents/` 复盘） | `D:\Faicad\faijs` | 仅文档引用 |

⚠ `src/**` 里的语料路径按 `src → 仓库根 → D:\Faicad` 计算（`join(here, '..', '..', 'FreeCAD-library')`）。
拆分前是 `join(here, '..', '..', '..', '..', …)`（monorepo 的 `packages/faijs-freecad/src`），**已全部修正**；再改包层级时必须同步改，否则 e2e 会 `existsSync` 失败而**静默 skip**（不是 fail）——这是拆分当天踩到的坑。

## 测量门

```
node node_modules/tsx/dist/cli.mjs scripts/rebased-sweep.ts \
  --only out/g0-only.txt --out out/g0-steps --report out/g0-rebased.json
```

`--only` 是语料相对路径清单；product stem 由 `D:\Faicad\fcstd-port\state\manifest.jsonl` 映射，保证 STEP 文件名与 truth 记录对齐。
它**在进程内直跑本仓 `src`**（不走 tgz），因此不需要 fcstd-port 侧重装依赖。

## dist 纪律

`fcstd-port` 消费的是**本仓 `dist`**（其 `package.json` 依赖 `file:` tgz）。改 `src` 后必须：

1. `npm run build`（`tsc -p tsconfig.build.json` + `fix-import-extensions`）
2. `npm pack`
3. 在 fcstd-port 侧重装该 tgz

只改 `src` 不 rebuild，直转验证**不算数**。

## License

AGPL-3.0-or-later — see [LICENSE](LICENSE) and [NOTICE](NOTICE).
