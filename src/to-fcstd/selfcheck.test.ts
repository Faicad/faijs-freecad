import { describe, it, expect, vi } from 'vitest';
import { verifyFcstdDocument, verifyFcstdEntries } from './selfcheck.js';
import { buildDocumentXml, fprops } from './xml.js';
import type { FcModel, FcNode, FcProp } from './ir.js';

const enc = new TextEncoder();

function boxNode(name: string): FcNode {
  const props = new Map<string, FcProp>();
  props.set('Label', fprops.string(name));
  return { name, type: 'Part::Box', statementId: 's1', fidelity: 'native', props };
}

function modelOf(nodes: FcNode[]): FcModel {
  return { nodes, ledger: { entries: [], gaps: [], visible: [], params: {} } };
}

function filletEdgesMember(count: number, entries: number = count): Uint8Array {
  const buf = new ArrayBuffer(4 + entries * 20);
  const dv = new DataView(buf);
  dv.setUint32(0, count, true);
  for (let i = 0; i < entries; i++) {
    const o = 4 + i * 20;
    dv.setInt32(o, i + 1, true);
    dv.setFloat64(o + 4, 1, true);
    dv.setFloat64(o + 12, 1, true);
  }
  return new Uint8Array(buf);
}

describe('to-fcstd selfcheck (static structure validation)', () => {
  it('accepts a model whose nodes match the emitted Document.xml', async () => {
    const node = boxNode('Box');
    const xml = buildDocumentXml({
      label: 't',
      objects: [{ type: node.type, name: node.name, props: node.props }],
    });
    expect(await verifyFcstdDocument(xml, modelOf([node]))).toEqual([]);
  });

  it('reports object-count and missing-object mismatches', async () => {
    const xml = buildDocumentXml({ label: 't', objects: [] });
    const problems = await verifyFcstdDocument(xml, modelOf([boxNode('Box')]));
    expect(problems).toContain('object count mismatch: parsed 0, model 1');
    expect(problems).toContain('missing object in Document.xml: Box');
  });

  it('reports type mismatches between Document.xml and the model', async () => {
    const node = boxNode('Box');
    const xml = buildDocumentXml({
      label: 't',
      objects: [{ type: node.type, name: node.name, props: node.props }],
    });
    const wrong = { ...node, type: 'Part::Cylinder' };
    const problems = await verifyFcstdDocument(xml, modelOf([wrong]));
    expect(problems).toContain('type mismatch for Box: parsed Part::Box, model Part::Cylinder');
  });

  it('reports link and linkList references to unknown objects', async () => {
    const props = new Map<string, FcProp>();
    props.set('Label', fprops.string('Box'));
    props.set('Base', fprops.link('Ghost'));
    props.set('Group', fprops.linkList(['Box', 'Missing']));
    const node: FcNode = { name: 'Box', type: 'Part::Box', statementId: 's1', fidelity: 'native', props };
    const xml = buildDocumentXml({
      label: 't',
      objects: [{ type: node.type, name: node.name, props: node.props }],
    });
    const problems = await verifyFcstdDocument(xml, modelOf([node]));
    expect(problems).toContain('Box.Base links unknown object Ghost');
    expect(problems).toContain('Box.Group links unknown object Missing');
  });

  it('reports a malformed Document.xml instead of throwing', async () => {
    // xmldom logs the fatal parse error through console.warn/error; capture it
    // so the CI zero-stderr gate stays clean.
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const problems = await verifyFcstdDocument('<Document><not-closed>', modelOf([]));
      expect(problems).toHaveLength(1);
      expect(problems[0]).toMatch(/^Document\.xml parse failed:/);
      expect(warn.mock.calls.length + error.mock.calls.length).toBeGreaterThan(0);
    } finally {
      warn.mockRestore();
      error.mockRestore();
    }
  });

  it('verifyFcstdEntries rejects missing Document.xml and missing/empty Shape caches', () => {
    expect(verifyFcstdEntries({})).toEqual(['missing Document.xml']);
    const xml = enc.encode('<Document><Part name="Box" file="Box.Shape.brp"/></Document>');
    expect(verifyFcstdEntries({ 'Document.xml': xml })).toEqual([
      'missing or empty Shape cache member: Box.Shape.brp',
    ]);
    expect(verifyFcstdEntries({ 'Document.xml': xml, 'Box.Shape.brp': new Uint8Array(0) })).toEqual([
      'missing or empty Shape cache member: Box.Shape.brp',
      'empty brp member: Box.Shape.brp',
    ]);
    expect(verifyFcstdEntries({ 'Document.xml': xml, 'Box.Shape.brp': enc.encode('DBRep_DrawableShape') })).toEqual([]);
    expect(verifyFcstdEntries({ 'Document.xml': xml, 'Ghost.brp': new Uint8Array(0) })).toContain(
      'empty brp member: Ghost.brp',
    );
  });

  it('verifyFcstdEntries checks the packed 20-byte FilletEdges layout', () => {
    const xml = enc.encode(
      '<Document><Property name="Edges" type="Part::PropertyFilletEdges"><FilletEdges file="Edges"/></Property></Document>',
    );
    expect(verifyFcstdEntries({ 'Document.xml': xml, Edges: filletEdgesMember(2) })).toEqual([]);
    expect(verifyFcstdEntries({ 'Document.xml': xml })).toEqual(['missing or empty FilletEdges member: Edges']);
    expect(verifyFcstdEntries({ 'Document.xml': xml, Edges: new Uint8Array(2) })).toEqual([
      'missing or empty FilletEdges member: Edges',
    ]);
    // Header claims 2 entries but only one packed entry is present.
    expect(verifyFcstdEntries({ 'Document.xml': xml, Edges: filletEdgesMember(2, 1) })).toEqual([
      'malformed FilletEdges member Edges: count=2, bytes=24',
    ]);
    // Legacy 24-byte padded entries must be rejected (FreeCAD reads 20-byte packed).
    expect(verifyFcstdEntries({ 'Document.xml': xml, Edges: new Uint8Array(4 + 2 * 24) }).length).toBe(1);
  });
});