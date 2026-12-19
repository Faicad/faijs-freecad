/**
 * L3′ — 认证制冻结加载登记（方案 §5.2，2026-12-18）。
 *
 * P1 把「发射 `cad.import_brep`」整体定性为非法，于是每一个非白名单 /
 * 兜底分支的对象都成了 gap、产品不发货。但用户的总目标是「支持所有 fcstd」，
 * 只有**确认无法支持**的部分才允许冻结加载。本模块把该政策落成机器契约：
 *
 *   未登记 ⇒ 拒绝；已登记（四元组完整 + 资产存在 + sha256 与真实字节相符）⇒ 放行。
 *
 * 登记发生在**转换期**：转换器在把 `.brp` 字节写进容器 `assets/` 的同一处，
 * 对真实字节算 sha256 并写下 provenance。运行期不再判断，也不存在「先跑再看」。
 *
 * 登记只声明四件事（§5.2）：L1 不可行、L2 不可行、API 面无等价算子、资产字节
 * 身份。它**不**声明几何正确性 —— 几何对错由 parity / e2e 裁决（§8），
 * 本模块不做运行期尝试，也不为「能跑」背书。
 */
import { createHash } from 'node:crypto';
import type { CadCall } from './feature-translate.js';
import type { FaiMapping, ObjectMappingEntry, L3PrimeProvenance } from './container.js';

/** L3′ 的 `parametricLevel` 字面值（见 `container.ts`）。 */
export const L3_PRIME_LEVEL = 'L3-prime' as const;

/** 门禁已经核对过的 faijs API 版本（§5.2 第 2 条的事实部分）。 */
export const API_CHECKED_VERSION = '@faicad/faijs@0.50.2';

const API_CHECKED = `${API_CHECKED_VERSION} cad op surface enumerated; no op expresses this semantics (escalate via docs/plans/2026-12-18-full-fcstd-conversion-plan.md §7)`;

const SHA256_RE = /^[0-9a-f]{64}$/;

/** hex sha256（转换期对真实资产字节计算）。 */
export function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/** 四元组是否完整（缺一项即「未认证」，门禁按 gap 拒绝）。 */
export function isL3PrimeCertified(entry: ObjectMappingEntry): boolean {
  const p = entry.provenance;
  if (!p) return false;
  return (
    typeof p.asset === 'string' && p.asset.length > 0 &&
    typeof p.sha256 === 'string' && SHA256_RE.test(p.sha256) &&
    typeof p.l1Attempt === 'string' && p.l1Attempt.length > 0 &&
    typeof p.l2Attempt === 'string' && p.l2Attempt.length > 0 &&
    typeof p.apiChecked === 'string' && p.apiChecked.length > 0
  );
}

const ASSET_KEY_RE = /^(.+)@s\d+$/;

/**
 * 解析一条 `cad.import_brep` 的 asset key 落在登记里的哪份资产上。
 *
 * D/§7：拆分资产的 op key 是 `<母key>@s<i>`，登记锚点仍是母资产
 * `provenance.asset`，逐份拆分资产的背书在 `entry.splitAssets`。返回
 * `{asset, sha256}`；key 不被登记覆盖时返回 undefined。
 */
function certifiedAssetFor(entry: ObjectMappingEntry, assetKey: string): { asset: string; sha256: string } | undefined {
  const p = entry.provenance;
  if (!isL3PrimeCertified(entry) || !p) return undefined;
  const baseOf = (s: string): string => s.replace(/^.*[/\\]/, '').replace(/\.brp$/i, '');
  if (baseOf(p.asset) === assetKey) return { asset: p.asset, sha256: p.sha256 };
  const m = ASSET_KEY_RE.exec(assetKey);
  if (m) {
    const want = `assets/${assetKey}.brp`;
    const sp = (entry.splitAssets ?? []).find((s) => s.asset === want);
    if (sp && SHA256_RE.test(sp.sha256)) return { asset: sp.asset, sha256: sp.sha256 };
  }
  return undefined;
}

/**
 * §5.2 第 1/2 条的静态 reason code：为什么 L1 / L2 都不可行。
 * 按 translator 落下的 `reason` 家族给出**可核查**的两句陈述，不做空泛断言。
 */
export function attemptsFor(reason: string | undefined, type: string): { l1Attempt: string; l2Attempt: string } {
  const r = reason ?? '';
  if (r.startsWith('shape-asset: fillet-non-edge-sub') || r.startsWith('shape-asset: chamfer-non-edge-sub')) {
    return {
      l1Attempt: 'edge-subset selection not expressible: the feature references a face/edge set whose lineage cannot be resolved statically',
      l2Attempt: 'the frozen .brp is a cumulative result of the whole chain, not an analytically reconstructible surface',
    };
  }
  if (r.startsWith('shape-asset: pad-upTo-missing-base') || r.startsWith('shape-asset: pocket-missing-dependency')) {
    return {
      l1Attempt: 'up-to-face / dependency target unresolved: the referenced base object has no emitted geometry',
      l2Attempt: 'no profile or direction can be recovered from the frozen .brp alone',
    };
  }
  if (r.startsWith('shape-asset: mirroring-missing-source') || r.startsWith('shape-asset: linear-pattern-missing-source')
    || r.startsWith('shape-asset: polar-pattern-missing-source')) {
    return {
      l1Attempt: `pattern/mirror source object has no emitted geometry (${type})`,
      l2Attempt: 'a pattern is not a single reconstructible surface; the instance count/axes live outside the frozen .brp',
    };
  }
  if (r.startsWith('shape-asset: compound-missing-members')) {
    return {
      l1Attempt: 'compound member list does not resolve to document objects',
      l2Attempt: 'a compound is an aggregate; its members cannot be reconstructed from the merged .brp',
    };
  }
  if (r.startsWith('shape-asset: cylinder-partial-angle') || r.startsWith('shape-asset: sphere-partial-angle')) {
    return {
      l1Attempt: `partial-angle ${type} is not among the parameterised primitive ops`,
      l2Attempt: 'the angular span is baked into the frozen .brp and is not recoverable as a reliable parameter',
    };
  }
  if (r.startsWith('shape-asset: linear-pattern-edge-dir-unsupported')) {
    return {
      l1Attempt: 'edge-direction-driven pattern axis is not expressible in the pattern op',
      l2Attempt: 'the per-instance transforms are baked into the frozen .brp',
    };
  }
  // 通用兜底：translator 已经先跑过白名单参数化分支（feature-translate.ts
  // 「P2-E6」注释），存活到这里的 import_brep 按构造即 L1 不可行。
  return {
    l1Attempt: `${type} has no structural parameterisation path in this converter (reason: ${r || 'shape-asset'})`,
    l2Attempt: 'the frozen .brp is not reliably reconstructible into analytic parameters',
  };
}

/** provenance 构造器：四元组一次成形（转换期调用，字段全部来自静态事实）。 */
export function makeProvenance(asset: string, bytes: Uint8Array, reason: string | undefined, type: string): L3PrimeProvenance {
  const a = attemptsFor(reason, type);
  return { asset, sha256: sha256Hex(bytes), l1Attempt: a.l1Attempt, l2Attempt: a.l2Attempt, apiChecked: API_CHECKED };
}

/**
 * §5.2 第 4 条 —— 冻结件自身的静态解析校验。
 *
 * `.brp` 是 CASCADE Topology V1 文本格式。这里只做**静态**可读性判定：
 * 头部合法 + 非空 + 含至少一条拓扑记录。不做内核加载（无 OCP 依赖），
 * 也不为几何正确性背书 —— 那是 parity 的职责。
 */
export function brepAssetLooksLoadable(bytes: Uint8Array | undefined): boolean {
  if (!bytes || bytes.length === 0) return false;
  const head = new TextDecoder('latin1').decode(bytes.subarray(0, Math.min(bytes.length, 4096)));
  // FreeCAD 写出的 `.brp` 有两种头部：直接 `CASCADE Topology V1`，或
  // `DBRep_DrawableShape` + 空行 + `CASCADE Topology V1`（Cloud_shelf 的
  // PartShape3/4/9 实测）。两者都是同一份 CASCADE Topology V1 文本格式。
  if (!/(^|\n)\s*(DBRep_DrawableShape\s*\n\s*)?CASCADE Topology V\d+/m.test(head)) return false;
  const text = new TextDecoder('latin1').decode(bytes);
  return /^(So|Fa|Wi|Sh|Co|Ve|Ed)\b/m.test(text);
}

/** 一条 L3′ 违规（字段与 `PurityViolation` 同形，便于合并）。 */
export interface L3PrimeViolation {
  name: string;
  type: string;
  reason: string;
}

export interface L3PrimeInput {
  calls: readonly CadCall[];
  memberNames: readonly string[];
  mapping: FaiMapping;
  /** 可选：取容器成员真实字节，用于核验 provenance.sha256（convert 总是传）。 */
  memberBytes?: (member: string) => Uint8Array | undefined;
}

/**
 * L3′ 准入检查。返回违规清单（空 = 通过）。三条判据：
 *
 *   1. 每条 `cad.import_brep` 调用的 source 对象必须**已登记**；
 *   2. 登记声明的资产必须在容器里，且（提供了 `memberBytes` 时）字节 sha256
 *      与登记值一致 —— 登记与发货资产绑定，防「登记后资产被换掉」；
 *   3. 容器里每个 `assets/*.brp` 必须有登记背书（无登记的复制即回归）；
 *       登记了却没有对应 import 调用的死登记同样记违规。
 *
 * 冒号前第一 token 固定为 `brep-dependency`，与既有 gap 归一口径兼容。
 */
export function collectL3PrimeViolations(input: L3PrimeInput): L3PrimeViolation[] {
  const violations: L3PrimeViolation[] = [];
  const byName = new Map(input.mapping.objects.map((o) => [o.name, o] as const));

  // 1 + 2 —— 发射点：未登记 / 资产缺失 / sha256 不符。
  const registeredSources = new Set<string>();
  const usedAssets = new Set<string>();
  for (const call of input.calls) {
    if (call.op !== 'cad.import_brep') continue;
    const assetKey = typeof call.params['asset'] === 'string' ? String(call.params['asset']) : undefined;
    const entry = byName.get(call.source);
    if (entry === undefined || !isL3PrimeCertified(entry) || entry.provenance === undefined) {
      violations.push({
        name: call.source,
        type: 'cad-call',
        reason: `brep-dependency: cad.import_brep emitted without L3-prime registration (asset ${assetKey ?? '?'})`,
      });
      continue;
    }
    const certified = certifiedAssetFor(entry, String(assetKey));
    if (certified === undefined) {
      violations.push({
        name: call.source,
        type: 'cad-call',
        reason: `brep-dependency: cad.import_brep asset ${assetKey ?? '?'} not covered by the L3-prime registration`,
      });
      continue;
    }
    registeredSources.add(call.source);
    usedAssets.add(certified.asset);
    const member = certified.asset;
    if (!input.memberNames.includes(member)) {
      violations.push({
        name: call.source,
        type: 'cad-call',
        reason: `brep-dependency: registered asset ${member} missing from container`,
      });
      continue;
    }
    const bytes = input.memberBytes?.(member);
    if (bytes !== undefined && sha256Hex(bytes) !== certified.sha256) {
      violations.push({
        name: call.source,
        type: 'cad-call',
        reason: `brep-dependency: registered asset ${member} sha256 mismatch (shipped bytes differ from registration)`,
      });
    }
  }

  // 3 —— 容器侧：每个 assets/*.brp 都要有登记背书；死登记也要报。
  const certifiedAssets = new Set<string>();
  for (const entry of input.mapping.objects) {
    if (!isL3PrimeCertified(entry) || entry.provenance === undefined) continue;
    certifiedAssets.add(entry.provenance.asset);
    // D/§7：拆分资产与母资产同等需要登记背书（防未登记复制回潮），且每份拆分
    // 资产都必须有对应的 import 调用 —— 与「死登记」同口径。
    for (const s of entry.splitAssets ?? []) {
      if (typeof s.asset !== 'string' || s.asset.length === 0 || !SHA256_RE.test(s.sha256)) continue;
      certifiedAssets.add(s.asset);
      if (!usedAssets.has(s.asset)) {
        violations.push({
          name: entry.name,
          type: entry.type,
          reason: `brep-dependency: split asset ${s.asset} registered without a matching cad.import_brep call`,
        });
      }
    }
    if (!registeredSources.has(entry.name)) {
      violations.push({
        name: entry.name,
        type: entry.type,
        reason: `brep-dependency: L3-prime registration without a matching cad.import_brep call`,
      });
    }
  }
  for (const member of input.memberNames) {
    if (!/^assets\/.+\.brp$/i.test(member)) continue;
    if (certifiedAssets.has(member)) continue;
    violations.push({
      name: member,
      type: '*member*',
      reason: 'brep-dependency: assets/*.brp member without L3-prime registration',
    });
  }

  return violations;
}
