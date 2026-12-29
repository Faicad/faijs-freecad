# fixtures/gears 全量转换与 parity 结果（2026-12-29）

## 1. 口径与流程

样本：`fixtures/gears` 10 个 `.fcstd`（freecad.gears 上游样例与测试数据，来源见
`fixtures/gears/SOURCES.md`）。沿用 `fixtures/bench`、`fixtures/qq` 同一闭环：
FreeCAD 真值 → fcstd→faijs 转换与候选根 BREP → v2 同内核 judge → 按判定归档到
`fixtures/gears/{MATCH,NEAR,MISMATCH}/<stem>/`。

采集命令：

```
node scripts/fcstd-parity-full.mjs --corpus fixtures \
  --list out/gears-input-list.txt --out out/gears-parity-v2 \
  --freecad "C:/Program Files/FreeCAD 1.1/bin/freecadcmd.exe" \
  --jobs 2 --timeout 600
```

产物：`out/gears-parity-v2/{truth,run,parity-v2.jsonl,parity-v2-summary.json,parity-v2-report.md}`。
truth FreeCAD 1.1.4（open-no-recompute）10/10 ok；converted 10 / ran 10；
gateSummary 与归档契约各校验 10 件，违规 0；`gate_false_pass` 0。

## 2. Parity 判定（10/10 MATCH）

| 文件 | 根数 | verdict | worst | 判据依据 |
|---|---:|---|---|---|
| bevel_gear_animation.fcstd | 2 | MATCH | 0 | byte-identical |
| bevel_gear_example.fcstd | 1 | MATCH | 0 | byte-identical |
| bevelgear.FCStd | 1 | MATCH | 0 | byte-identical |
| bicycle_chainring.FCStd | 1 | MATCH | 2.8388e-8 | 指标全等 |
| gear-shaft.FCStd | 1 | MATCH | 0 | byte-identical |
| gear_from_picture.fcstd | 1 | MATCH | 0 | byte-identical |
| gear_rack.FCStd | 1 | MATCH | 0 | 指标全等 |
| involute_gear.FCStd | 1 | MATCH | 0 | 指标全等 |
| involute_gear_test.FCStd | 4 | MATCH | 0 | byte-identical |
| timing_gear_example.FCStd | 1 | MATCH | 1.4236e-16 | 指标全等 |

## 3. 归档

按其他子目录同构归档五件套（`product.fai.zip`、`model/*.faijs`、`assets/*.brp`、
`mapping.json`、`manifest.json`），由 `scripts/_archive-one.ts` 以当前 HEAD 生成：

```
fixtures/gears/MATCH = 10   NEAR = 0   MISMATCH = 0
```

## 4. 特征说明

`fixtures/gears` 的齿轮特征来自 freecad.gears 外部 Python 工作台，转换产物中
L3′ 导入 BRep 与 preserved 占比较高（见 `out/gears/rows.jsonl`），属于该语料
的固有形态；在 v2 judge 下 10 件几何量（体积/面积/包围盒/质心/拓扑计数）与
FreeCAD 真值全部一致。