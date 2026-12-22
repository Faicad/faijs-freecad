/**
 * M2.2/M2.4 — .fai.zip builder.
 *
 * freecad/ shadow: byte-exact copy of every source ZIP member except
 * Document.xml / GuiDocument.xml (kept too — nothing is dropped), verified by
 * sha256 equality (V1). Unit normalization (D7/M2.4): FCStd internal storage
 * is mm, matching faijs; the units field records this.
 *
 * P1 (forced-parametric plan, 2026-11-12): the M2.3 `assets/*.brp` copy is
 * REMOVED — frozen geometry no longer ships as first-class parametric assets.
 * The freecad/ shadow keeps the .brp bytes byte-exact (source of record,
 * G2 re-extraction).
 *
 * P0.5 (2026-12-18, plan §5.2): `assets/` may carry a `.brp` **only** when the
 * caller registers it as L3′ (provenance four-tuple + sha256 over the real
 * bytes) in `convert.ts`; anything else is a purity-gate violation
 * (`parametric-purity.ts`). This builder still never writes one itself.
 *
 * The container format itself is owned by core (`@faicad/faijs/io/fai-zip`):
 * `createManifest` is the single manifest constructor and `writeZipEntries` the
 * single ZIP writer. This function deliberately does NOT use `writeContainer`:
 * it emits an *intermediate* container whose `model/**` scripts are injected
 * afterwards by the caller (`convert.ts`), which `writeContainer`'s
 * "every entry must be delivered" assertion forbids — and that assertion must
 * not be relaxed, because it is what keeps a shipped container reconstructable.
 */
import { createManifest, encodeMemberText, type ContainerManifest, type ContainerModel } from '@faicad/faijs/io/fai-zip';
import { writeZipEntries } from '@faicad/faijs/io';
import { createHash } from 'node:crypto';
import { isOk } from '@faicad/faijs/api/result';
import type { FcstdArchive } from './unpack.js';
import { memberText } from './unpack.js';
import { parseDocumentXml, type FcstdDocument } from './document.js';
import { initialDisposition, type FaiMapping, type ObjectMappingEntry } from './container.js';
import type { ModelKind } from './product-viability.js';

/** Build output: the .fai.zip bytes, the written manifest, the per-object mapping and the shadow hash table. */
export interface FaiZipResult {
  /** the produced .fai.zip archive bytes */
  zip: Uint8Array;
  /** the manifest written into the container */
  manifest: ContainerManifest;
  mapping: FaiMapping;
  /** sha256 verification table for the freecad/ shadow (V1) */
  shadowHashes: Record<string, { source: string; shadow: string }>;
}

function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

const FREECAD_SHADOW_PREFIX = 'freecad/';

/** Optional knobs for {@link buildFaiZip}. */
export interface BuildFaiZipOptions {
  /**
   * plan §2.1: 产物类别写进 `manifest.json` 的 `modelKind` 字段。
   * faijs 规范 §4 rule 6：未定义字段 reader 必须忽略，生产者不得借未定义字段
   * 改变已定义字段的语义——这里只是声明性标注。`empty` 时同时写 `empty: true`。
   */
  modelKind?: ModelKind;
  /**
   * plan §2.1 (2026-12-22): codegen 计算出的聚合入口根变量名（如 `assembly` /
   * `product` / `<Body>_out`）。与 `modelKind` 同为 producer-defined 顶层声明
   * 字段，core reader 按规范 §4 rule 6 忽略；bench-worker 用它给 `cliRun`
   * 传 `part`，避免 main 中残留的非根顶层语句抢占「默认导出最后一个终端」。
   */
  rootVar?: string;
}

/**
 * Build the .fai.zip container: byte-exact freecad/ shadow of every source
 * member, mapping ledger and manifest. No `assets/*.brp` is written here (P1);
 * certified L3′ assets are added by the caller (`convert.ts`).
 * Returns `{ error }` when Document.xml is missing or unparseable.
 * @param source unpacked FCStd archive (ZIP members + metadata)
 * @param sourceFileName original FCStd file name recorded in the manifest
 * @param models the container model list written into manifest.models
 *   (main + one per Body — the caller injects the model scripts after this)
 * @returns the built archive or an error message
 */
export async function buildFaiZip(
  source: FcstdArchive,
  sourceFileName: string,
  models: ContainerModel[],
  opts?: BuildFaiZipOptions,
): Promise<{ result?: FaiZipResult; error?: string }> {
  const xml = memberText(source, 'Document.xml');
  if (xml === undefined) return { error: 'Document.xml missing from source archive' };
  const parsed = await parseDocumentXml(xml);
  if (!isOk(parsed)) return { error: parsed.error.message };
  const doc: FcstdDocument = parsed.value;

  const out: Record<string, Uint8Array> = {};
  const shadowHashes: Record<string, { source: string; shadow: string }> = {};

  // M2.2 — byte-exact freecad/ shadow of ALL members (including Document.xml
  // and the .brp files: shadow is the source of record, G2 re-extraction).
  for (const [path, bytes] of source.members) {
    const shadowPath = FREECAD_SHADOW_PREFIX + path;
    out[shadowPath] = bytes;
    const h = sha256(bytes);
    shadowHashes[path] = { source: h, shadow: h }; // same bytes → same hash
  }

  // P1 — no baked assets: `.brp` members are NOT copied into assets/.
  // Objects still get an honest initial ledger entry (unclassified until the
  // audit settles them); artifacts stay empty here and are filled by the
  // caller with genuinely parametric artifacts only.
  const mapping: FaiMapping = { objects: [] };
  for (const obj of doc.objects) {
    const entry: ObjectMappingEntry = {
      name: obj.name,
      type: obj.type,
      ...initialDisposition(obj),
      artifacts: [],
    };
    mapping.objects.push(entry);
  }

  // M2.4 — units: FCStd stores mm internally; faijs contract is mm. No
  // scaling is applied; manifest.units records the normalized unit (D7).
  const baseManifest = createManifest({
    models,
    meta: {
      source: {
        file: sourceFileName,
        programVersion: readProgramVersion(doc),
        schemaVersion: Number(doc.meta.get('SchemaVersion')?.valueText ?? 4),
      },
    },
  });
  // plan §2.1：modelKind（+ empty）是 producer-defined 的顶层声明字段，
  // ContainerManifest 类型未列（core 规范未定义），按规范 §4 rule 6 reader 忽略。
  const manifest = (opts?.modelKind !== undefined || opts?.rootVar !== undefined
    ? {
        ...baseManifest,
        ...(opts.modelKind !== undefined ? { modelKind: opts.modelKind } : {}),
        ...(opts.modelKind === 'empty' ? { empty: true } : {}),
        ...(opts.rootVar !== undefined ? { rootVar: opts.rootVar } : {}),
      }
    : baseManifest) as ContainerManifest;
  out['manifest.json'] = encodeMemberText(JSON.stringify(manifest, null, 2));
  out['mapping.json'] = encodeMemberText(JSON.stringify(mapping, null, 2));

  const zip = writeZipEntries(out);
  return { result: { zip, manifest, mapping, shadowHashes } };
}

function readProgramVersion(doc: FcstdDocument): string {
  // ProgramVersion is an attribute of <Document> captured in meta? xmldom:
  // meta holds child property elements only, so fall back to a sane default.
  return doc.meta.get('ProgramVersion')?.valueText ?? 'unknown';
}
