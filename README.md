# @faicad/faijs-freecad

FCStd reader and .fai.js conversion pipeline for [faijs](https://www.npmjs.com/package/@faicad/faijs) — unpack, sketch parse/solve, feature translate, batch CLI.

## 外部依赖（仓外兄弟目录，不在本仓内）

本仓 2026-10-05 从 faijs monorepo 拆出为独立 git 仓。语料与转换工程**刻意留在本仓之外**，且这些路径**因机器而异**——文档中一律用占位符/环境变量指代，不写死某台机器的绝对路径：

| 用途 | 占位符 | 本机实例（2026-12-17，仅示意） | 被谁消费 |
| --- | --- | --- | --- |
| FCStd 语料（约 3,200 个 `.FCStd`） | `<CORPUS_ROOT>`，即环境变量 `FAIJS_FCSTD_CORPUS` | `C:\git\F-CAD\FreeCAD-library`（FreeCAD 安装根下的 `FreeCAD-library/` 子目录） | `src/*.e2e.test.ts`、`scripts/rebased-sweep.ts` |
| 转换工程（`run-sweep` / `step-invariants.py` / `parity-judge.py` / truth） | 仓库同级目录 `../fcstd-port` | `C:\my\Faicad\fcstd-port` | `state/manifest.jsonl`（rel → product stem 映射）、`test/FreeCAD/fixtures` |
| faijs monorepo（core + 历史文档 / `.agents/` 复盘） | 仓库同级目录 `../faijs` | `C:\my\Faicad\faijs` | 仅文档引用 |

**语料根解析**统一走 `src/corpus-root.ts`：优先 `FAIJS_FCSTD_CORPUS`（兼容旧别名 `FAIJS_CORPUS`），未设置时回退到「仓库同级 `../../FreeCAD-library`」的相对推导。本机语料不在该相对位置，所以跑语料用例时要显式指向本机克隆，例如：

```
FAIJS_FCSTD_CORPUS='C:\git\F-CAD\FreeCAD-library' npm test
```

⚠ 语料缺失时 e2e **静默 skip 而不是 fail**（`existsSync` 判定）——覆盖率会悄悄归零。这正是拆分当天踩到的坑；现在用环境变量把「语料在哪」变成显式输入，换机器只需改这一个变量。`scripts/` 下的历史诊断探针仍写着旧绝对路径，属已知遗留（见 `docs/plans/2026-12-17-faijs-050-upgrade-audit.md`）。

## 测量门

```
node node_modules/tsx/dist/cli.mjs scripts/rebased-sweep.ts \
  --only out/g0-only.txt --out out/g0-steps --report out/g0-rebased.json
```

`--only` 是语料相对路径清单（相对 `<CORPUS_ROOT>`）；product stem 由 `../fcstd-port/state/manifest.jsonl` 映射，保证 STEP 文件名与 truth 记录对齐。
它**在进程内直跑本仓 `src`**（不走 tgz），因此不需要 fcstd-port 侧重装依赖。

## dist 纪律

`fcstd-port` 消费的是**本仓 `dist`**（其 `package.json` 依赖 `file:` tgz）。改 `src` 后必须：

1. `npm run build`（`tsc -p tsconfig.build.json` + `fix-import-extensions`）
2. `npm pack`
3. 在 fcstd-port 侧重装该 tgz

只改 `src` 不 rebuild，直转验证**不算数**。

## License

AGPL-3.0-or-later — see [LICENSE](LICENSE) and [NOTICE](NOTICE).
