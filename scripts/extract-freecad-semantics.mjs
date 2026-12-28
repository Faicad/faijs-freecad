/**
 * 从固定版本 FreeCAD 源码正向抽取语义基线（P1-0 / P1-3；Source-first）。
 *
 * 只读源码文本，不运行 FreeCAD，也不依赖本机绝对路径：调用方传
 * `--freecad-src`（或 FREECAD_SRC，缺省相对本仓 `../freecad`）。输出：
 *   - source-baseline.json：commit + 语义锚点（file/line/symbol/sourceRef）
 *   - property-matrix.json：ADD_PROPERTY / PropertyEnumeration 覆盖矩阵
 *
 * 用法：
 *   node scripts/extract-freecad-semantics.mjs --freecad-src ../freecad
 *   node scripts/extract-freecad-semantics.mjs --check   # 校验已提交文件与源码一致
 */
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '..');

function arg(name) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}
const CHECK = process.argv.includes('--check');
const SRC = resolve(arg('freecad-src') ?? process.env.FREECAD_SRC ?? join(REPO, '..', 'freecad'));
const OUT = resolve(arg('out') ?? join(REPO, 'docs', 'spec', 'freecad-semantics'));

if (!existsSync(SRC)) {
  console.error(`FreeCAD source not found: ${SRC} (pass --freecad-src <dir>)`);
  process.exit(2);
}

function git(args) {
  try {
    return execFileSync('git', ['-C', SRC, ...args], { encoding: 'utf8' }).trim();
  } catch {
    return '';
  }
}

const commit = git(['rev-parse', 'HEAD']);
const describe = git(['describe', '--always', '--tags']);
if (!commit) {
  console.error(`not a git checkout or git unavailable: ${SRC}`);
  process.exit(2);
}

const sha256 = (text) => createHash('sha256').update(text).digest('hex');
const readRel = (rel) => {
  const abs = join(SRC, rel);
  return existsSync(abs) ? readFileSync(abs, 'utf8') : null;
};
const lineOf = (text, pattern) => {
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) if (pattern.test(lines[i])) return i + 1;
  return null;
};

// 语义锚点：每条规则必须能指回 FreeCAD 源码符号；line/hash 由脚本生成。
const ANCHOR_SPECS = [
  {
    id: 'doc.global-placement',
    file: 'src/App/GeoFeature.cpp',
    symbol: 'GeoFeature::getGlobalPlacement',
    pattern: /GeoFeature::getGlobalPlacement\s*\(const\s+DocumentObject/,
    rule: '对象显示态全局 Placement = 所属 group 的 globalGroupPlacement() * 对象本地 Placement',
  },
  {
    id: 'doc.group-placement',
    file: 'src/App/GeoFeatureGroupExtension.cpp',
    symbol: 'GeoFeatureGroupExtension::recursiveGroupPlacement',
    pattern: /GeoFeatureGroupExtension::recursiveGroupPlacement\s*\(/,
    rule: '嵌套 group 的全局 Placement 沿父链递归相乘（父 group 全局 * 当前 group 本地）',
  },
  {
    id: 'doc.group-global-entry',
    file: 'src/App/GeoFeatureGroupExtension.cpp',
    symbol: 'GeoFeatureGroupExtension::globalGroupPlacement',
    pattern: /GeoFeatureGroupExtension::globalGroupPlacement\s*\(/,
    rule: 'group 自身全局 Placement 的唯一入口，recompute 期间可能抛异常',
  },
  {
    id: 'pd.feature-hidden-placement',
    file: 'src/Mod/PartDesign/App/Feature.cpp',
    symbol: 'Feature::Feature',
    pattern: /Placement\.setStatus\s*\(\s*App::Property::Hidden\s*,\s*true\s*\)/,
    rule: 'PartDesign Feature 的 Placement 属性隐藏；几何 placement 由支持链/Body 决定',
  },
  {
    id: 'pd.feature-suppressed-shape',
    file: 'src/Mod/PartDesign/App/Feature.cpp',
    symbol: 'Feature::updateSuppressedShape',
    pattern: /void\s+Feature::updateSuppressedShape\s*\(/,
    rule: 'Suppressed feature 的 Shape 被替换为无 placement 的空形状',
  },
  {
    id: 'pd.profile-shape',
    file: 'src/Mod/PartDesign/App/FeatureSketchBased.cpp',
    symbol: 'ProfileBased::getProfileShape',
    pattern: /ProfileBased::getProfileShape\s*\(/,
    rule: 'SketchBased feature 的 profile 由 Support/Attachment/Placement 链解析到全局坐标系',
  },
  {
    id: 'part.attach-calculate',
    file: 'src/Mod/Part/App/Attacher.cpp',
    symbol: 'AttachEngine::calculateAttachedPlacement',
    pattern: /AttachEngine::calculateAttachedPlacement\s*\(/,
    rule: 'Attachment 解析入口：Support subshape 取全局 Placement 后按 MapMode/AttachmentOffset 计算',
  },
  {
    id: 'part.attach-map-modes',
    file: 'src/Mod/Part/App/Attacher.cpp',
    symbol: 'AttachEngine::eMapModeStrings',
    pattern: /AttachEngine::eMapModeStrings\s*\[/,
    rule: 'MapMode 枚举名/下标顺序的权威来源',
  },
  {
    id: 'toposhape.property-save',
    file: 'src/Mod/Part/App/PropertyTopoShape.cpp',
    symbol: 'PropertyPartShape::Save',
    pattern: /PropertyPartShape::Save\s*\(/,
    rule: 'FCStd Document.xml 中 Shape 属性写出形式（含 Part file= 成员引用）',
  },
  {
    id: 'toposhape.property-restore',
    file: 'src/Mod/Part/App/PropertyTopoShape.cpp',
    symbol: 'PropertyPartShape::Restore',
    pattern: /PropertyPartShape::Restore\s*\(/,
    rule: 'FCStd 打开时 Shape 属性恢复：优先读 .brp 资产与元素 Map/Table',
  },
  {
    id: 'app.link-transform',
    file: 'src/App/Link.cpp',
    symbol: 'LinkBaseExtension::getTransform',
    pattern: /LinkBaseExtension::getTransform\s*\(/,
    rule: 'App::Link 的显示几何变换（linkTransform / 缩放）权威计算',
  },
  {
    id: 'pd.transformed-originals',
    file: 'src/Mod/PartDesign/App/FeatureTransformed.cpp',
    symbol: 'Transformed::getOriginals',
    pattern: /Transformed::getOriginals\s*\(/,
    rule: 'Pattern/Mirrored 的 Originals 按 Body Group 历史排序并过滤 suppressed',
  },
  {
    id: 'pd.dressup-addsubshape',
    file: 'src/Mod/PartDesign/App/FeatureDressUp.cpp',
    symbol: 'DressUp::AddSubShape',
    pattern: /AddSubShape\.setStatus\s*\(/,
    rule: 'Fillet/Chamfer/Draft 等 DressUp 以 AddSubShape 作为几何缓存/输出',
  },
  {
    id: 'pd.body-execute',
    file: 'src/Mod/PartDesign/App/Body.cpp',
    symbol: 'Body::execute',
    pattern: /Body::execute\s*\(/,
    rule: 'PartDesign::Body 的 Tip/Group 组合语义入口',
  },
  // ---- N2：容器根 / Group / Compound / Link 根与成员可见性（oracle = FreeCAD 1.1.4.20260928） ----
  {
    id: 'doc.shape-attr-fallback',
    file: 'src/App/PropertyContainerPyImp.cpp',
    symbol: 'PropertyContainerPy::getCustomAttributes',
    pattern: /Base::streq\(attr, "Shape"\)/,
    rule:
      'Python 访问任意 DocumentObject.Shape 时，若无 Shape 属性则回退到 Part.getShape(obj)；返回空形状时属性缺失',
  },
  {
    id: 'doc.getshape-entry',
    file: 'src/Mod/Part/App/AppPartPy.cpp',
    symbol: 'Part::getShape',
    pattern: /Py::Object getShape\(const Py::Tuple/,
    rule:
      'Part.getShape(obj) 调 Feature::getTopoShape(obj, Transform)；默认不带 ResolveLink，非 Part::Feature 对象的显示几何由此派生',
  },
  {
    id: 'doc.group-subobjects',
    file: 'src/App/GroupExtension.cpp',
    symbol: 'GroupExtension::extensionGetSubObjects',
    pattern: /GroupExtension::extensionGetSubObjects\s*\(/,
    rule:
      'GroupExtension（App::DocumentObjectGroup / App::Part 等）的 subObjects = Group 列表中所有已挂接成员的 "<name>."',
  },
  {
    id: 'doc.nongeo-group',
    file: 'src/App/GeoFeatureGroupExtension.h',
    symbol: 'GeoFeatureGroupExtension::isNonGeoGroup',
    pattern: /static bool isNonGeoGroup\s*\(/,
    rule:
      'isNonGeoGroup = 带 GroupExtension 但不带 GeoFeatureGroupExtension：App::DocumentObjectGroup 属非几何 group，App::Part / PartDesign::Body 属几何 group',
  },
  {
    id: 'doc.group-runtime-shape',
    file: 'src/Mod/Part/App/PartFeature.cpp',
    symbol: '_getTopoShape',
    pattern: /shape\.makeElementCompound\(shapes\);/,
    rule:
      '无自有 Shape 的普通对象（App::DocumentObjectGroup 等）的运行时 Shape = 可见 subObjects 形状的 compound（makeElementCompound），成员形状经全局 Placement 变换',
  },
  {
    id: 'doc.group-visible-member',
    file: 'src/Mod/Part/App/PartFeature.cpp',
    symbol: '_getTopoShape',
    pattern: /visible < 0 && subObj && !subObj->Visibility\.getValue\(\)/,
    rule:
      '普通 group 的成员可见性：visible<0（未识别子元素）且成员 Visibility=false 时跳过，不计入 group 的 compound Shape',
  },
  {
    id: 'doc.inlist-consumers',
    file: 'src/App/DocumentObject.cpp',
    symbol: 'DocumentObject::getInList',
    pattern: /DocumentObject::getInList\(\) const/,
    rule:
      'getInList() 返回所有引用该对象的消费者（Link/LinkList 属性）；根判定中若消费者自身有 Shape 且不是纯容器/datum/sketch，则本对象被消费',
  },
  {
    id: 'doc.link-element-count',
    file: 'src/App/Link.cpp',
    symbol: 'LinkBaseExtension::_getElementCountValue',
    pattern: /LinkBaseExtension::_getElementCountValue\s*\(/,
    rule:
      'App::Link 的 ElementCount（链接数组重复度）；链接普通 group 时 linkedPlainGroup() 使 ElementCount 属性不生效',
  },
  {
    id: 'doc.link-visibility',
    file: 'src/App/Link.cpp',
    symbol: 'LinkBaseExtension::extensionIsElementVisible',
    pattern: /LinkBaseExtension::extensionIsElementVisible\s*\(/,
    rule:
      'App::Link 子元素可见性：有 VisibilityList 时按元素索引取值，否则透传给链接目标对象的 isElementVisible',
  },
  {
    id: 'doc.compound-execute',
    file: 'src/Mod/Part/App/FeatureCompound.cpp',
    symbol: 'Compound::execute',
    pattern: /Compound::execute\s*\(/,
    rule:
      'Part::Compound 的 Shape = Links 去重后各链接对象（ResolveLink|Transform 取全局形状）的 makeElementCompound；空链接集合得到空 compound',
  },
];

const anchors = [];
const fileHashes = new Map();
for (const spec of ANCHOR_SPECS) {
  const text = readRel(spec.file);
  if (text === null) {
    anchors.push({ id: spec.id, rule: spec.rule, file: spec.file, symbol: spec.symbol, missing: true });
    continue;
  }
  if (!fileHashes.has(spec.file)) fileHashes.set(spec.file, sha256(text));
  const line = lineOf(text, spec.pattern);
  if (line === null) {
    anchors.push({
      id: spec.id, rule: spec.rule, file: spec.file, symbol: spec.symbol, missing: true,
      note: 'pattern not found in this FreeCAD revision',
    });
    continue;
  }
  anchors.push({
    id: spec.id,
    rule: spec.rule,
    file: spec.file,
    symbol: spec.symbol,
    line,
    sourceRef: `${spec.file}:${line}`,
  });
}

/** 扫描 ADD_PROPERTY / ADD_PROPERTY_TYPE（括号配平，忽略字符串内括号）。 */
function scanAddProperties(text) {
  const out = [];
  const re = /ADD_PROPERTY(?:_TYPE)?\s*\(/g;
  let m;
  while ((m = re.exec(text))) {
    const start = m.index;
    const kind = m[0].startsWith('ADD_PROPERTY_TYPE') ? 'ADD_PROPERTY_TYPE' : 'ADD_PROPERTY';
    let i = re.lastIndex - 1;
    let depth = 0;
    let inStr = null;
    let esc = false;
    for (; i < text.length; i++) {
      const ch = text[i];
      if (inStr) {
        if (esc) esc = false;
        else if (ch === '\\') esc = true;
        else if (ch === inStr) inStr = null;
        continue;
      }
      if (ch === '"' || ch === "'") { inStr = ch; continue; }
      if (ch === '(') depth++;
      else if (ch === ')') {
        depth--;
        if (depth === 0) break;
      }
    }
    const raw = text.slice(start, Math.min(text.length, i + 1));
    const inner = text.slice(re.lastIndex, i);
    const args = [];
    let cur = '';
    let d = 0;
    inStr = null;
    esc = false;
    for (const ch of inner) {
      if (inStr) {
        cur += ch;
        if (esc) esc = false;
        else if (ch === '\\') esc = true;
        else if (ch === inStr) inStr = null;
        continue;
      }
      if (ch === '"' || ch === "'") { inStr = ch; cur += ch; continue; }
      if (ch === '(' || ch === '[' || ch === '{' || ch === '<') d++;
      if (ch === ')' || ch === ']' || ch === '}' || ch === '>') d--;
      if (ch === ',' && d === 0) { args.push(cur.trim()); cur = ''; } else cur += ch;
    }
    if (cur.trim()) args.push(cur.trim());
    const line = text.slice(0, start).split('\n').length;
    out.push({
      name: args[0] ?? '',
      kind,
      group: args[2] ?? '',
      propertyType: kind === 'ADD_PROPERTY_TYPE' ? (args[3] ?? '') : '',
      line,
      raw: raw.replace(/\s+/g, ' ').slice(0, 240),
    });
  }
  return out;
}

function scanEnums(text) {
  const arrays = new Map();
  const arrRe = /(?:static\s+)?const\s+char\s*\*\s*(\w+)\s*\[\s*\]\s*=\s*\{([\s\S]*?)\}\s*;/g;
  let m;
  while ((m = arrRe.exec(text))) {
    const vals = [...m[2].matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((x) => x[1]);
    if (vals.length) arrays.set(m[1], vals);
  }
  const out = [];
  const setRe = /(\w+)\.setEnums\s*\(\s*(\w+)\s*\)/g;
  while ((m = setRe.exec(text))) {
    out.push({
      property: m[1],
      enumArray: m[2],
      values: arrays.get(m[2]) ?? null,
      line: text.slice(0, m.index).split('\n').length,
    });
  }
  return out;
}

const MODULES = [
  { name: 'App', dir: 'src/App' },
  { name: 'PartDesign', dir: 'src/Mod/PartDesign/App' },
  { name: 'Part', dir: 'src/Mod/Part/App' },
  { name: 'Sketcher', dir: 'src/Mod/Sketcher/App' },
];
const moduleMatrix = [];
for (const mod of MODULES) {
  const absDir = join(SRC, mod.dir);
  if (!existsSync(absDir)) continue;
  const files = execFileSync('git', ['-C', SRC, 'ls-files', `${mod.dir}/*.cpp`], { encoding: 'utf8' })
    .split(/\r?\n/).filter(Boolean).sort();
  const properties = [];
  const enums = [];
  for (const rel of files) {
    const text = readRel(rel);
    if (text === null) continue;
    for (const p of scanAddProperties(text)) properties.push({ ...p, file: rel });
    for (const e of scanEnums(text)) enums.push({ ...e, file: rel });
  }
  moduleMatrix.push({
    module: mod.name,
    dir: mod.dir,
    files: files.length,
    propertyCount: properties.length,
    enumCount: enums.length,
    properties,
    enums,
  });
}

const attachText = readRel('src/Mod/Part/App/Attacher.cpp') ?? '';
const mapModeMatch = /AttachEngine::eMapModeStrings\[\]\s*=\s*\{([\s\S]*?)\};/.exec(attachText);
const mapModeNames = mapModeMatch
  ? [...mapModeMatch[1].matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((x) => x[1])
  : [];

const baseline = {
  schemaVersion: 1,
  generatedBy: 'scripts/extract-freecad-semantics.mjs',
  freecad: {
    repository: 'FreeCAD/FreeCAD',
    commit,
    describe,
  },
  fileSha256: Object.fromEntries([...fileHashes.entries()].sort(([a], [b]) => a.localeCompare(b))),
  anchors,
  enums: {
    mapMode: mapModeNames.slice(0, 7),
    mapModeCount: mapModeNames.length,
  },
};
const matrix = {
  schemaVersion: 1,
  generatedBy: 'scripts/extract-freecad-semantics.mjs',
  freecad: baseline.freecad,
  modules: moduleMatrix,
};
const baselineText = `${JSON.stringify(baseline, null, 2)}\n`;
const matrixText = `${JSON.stringify(matrix, null, 2)}\n`;

if (CHECK) {
  let failed = false;
  for (const [name, expected] of [
    ['source-baseline.json', baselineText],
    ['property-matrix.json', matrixText],
  ]) {
    const p = join(OUT, name);
    const actual = existsSync(p) ? readFileSync(p, 'utf8') : '';
    const sameCommit = actual.includes(`"commit": "${commit}"`);
    if (actual !== expected) {
      console.error(`[freecad-semantics] out of date: ${name} (committedFreecadCommit=${sameCommit})`);
      failed = true;
    }
  }
  if (failed) process.exit(1);
  console.log(`[freecad-semantics] up to date @ ${commit} (${relative(REPO, OUT)})`);
} else {
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, 'source-baseline.json'), baselineText);
  writeFileSync(join(OUT, 'property-matrix.json'), matrixText);
  const missing = anchors.filter((a) => a.missing).length;
  console.log(`[freecad-semantics] wrote ${relative(REPO, OUT)} @ ${commit}: anchors=${anchors.length} missing=${missing} modules=${moduleMatrix.map((m) => `${m.module}:${m.propertyCount}`).join(',')}`);
}