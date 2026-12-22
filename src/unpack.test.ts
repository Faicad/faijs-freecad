/**
 * plan §2.7（2026-12-22）— FCStd 解包资源上限：大文档不再被 io/zip 默认
 * 9999-entry 上限误杀（鞋模 13,986 entries），超限仍是显式 `too-large`。
 */
import { describe, it, expect } from 'vitest';
import { writeZipEntries } from '@faicad/faijs/io/zip';
import { unpackFcstd, readZipTotals, FCSTD_UNPACK_LIMITS } from './unpack.js';

const enc = (s: string) => new TextEncoder().encode(s);

function makeZip(count: number): Uint8Array {
  const table: Record<string, Uint8Array> = { 'Document.xml': enc('<Document/>') };
  for (let i = 0; i < count; i++) table[`PartShape${i}.brp`] = enc('x');
  return writeZipEntries(table);
}

describe('unpackFcstd 资源上限', () => {
  it('超过旧 9999 entry 默认上限的合法大文档照常解包（鞋模 13,986 entries）', () => {
    const zip = makeZip(11_000);
    const res = unpackFcstd(zip);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.entryCount).toBe(11_001);
    expect(res.value.members.has('Document.xml')).toBe(true);
  });

  it('readZipTotals 从中央目录读出 entries 与解压字节数', () => {
    const zip = makeZip(10);
    const totals = readZipTotals(zip);
    expect(totals?.entries).toBe(11);
    expect(totals?.uncompressedBytes).toBe('<Document/>'.length + 10);
  });

  it('超过调用方给定限额 ⇒ 显式 too-large（不是 not-zip）', () => {
    const zip = makeZip(20);
    const res = unpackFcstd(zip, { maxEntries: 10 });
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error.kind).toBe('too-large');
  });

  it('默认限额覆盖鞋模量级（≥ 14k entries），仍是有限的内存保护上限', () => {
    expect(FCSTD_UNPACK_LIMITS.maxEntries).toBeGreaterThanOrEqual(14_000);
    expect(FCSTD_UNPACK_LIMITS.maxEntries).toBeLessThanOrEqual(1_000_000);
    expect(FCSTD_UNPACK_LIMITS.maxUncompressedBytes).toBeGreaterThan(64 * 1024 * 1024);
  });

  it('非 ZIP / 缺 Document.xml 的分类保持不变', () => {
    expect(unpackFcstd(enc('not a zip')).ok).toBe(false);
    const noDoc = writeZipEntries({ 'other.txt': enc('x') });
    const r = unpackFcstd(noDoc);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.kind).toBe('no-document-xml');
  });
});