import { describe, it, expect } from 'vitest';
import { analyzeFaijs } from './frontend.js';
import { planFcstd } from './plan.js';
import { FcGapError, type FcGap } from './ir.js';
import type { RehearsalFacts } from './rehearse.js';

function emptyFacts(outputs: string[]): RehearsalFacts {
  return {
    shapes: new Map(),
    statementShapes: new Map(),
    outputs,
    scalars: new Map(),
    edgeSelections: new Map(),
    faceSelections: new Map(),
    assemblySolves: new Map(),
  };
}

function runPlan(code: string): { model?: ReturnType<typeof planFcstd>; gaps?: FcGap[] } {
  const frontend = analyzeFaijs(code);
  const outputs = [...new Set(frontend.lines.flatMap((l) => l.outputs))];
  try {
    return { model: planFcstd({ frontend, facts: emptyFacts(outputs) }) };
  } catch (e) {
    if (e instanceof FcGapError) return { gaps: e.gaps };
    throw e;
  }
}

describe('to-fcstd plan: faijs 0.57 entity selection chains', () => {
  it('resolves cad.edges(base).nth(idx0) to 1-based EdgeN in the native Part::Fillet', () => {
    const { model, gaps } = runPlan(`const b = cad.box(10, 10, 10)
const f = cad.fillet(b, { edges: [cad.edges(b).nth(16, { kernel: 'occt' })], radius: 1 })
`);
    expect(gaps).toBeUndefined();
    expect(model).toBeTruthy();
    const fillet = model!.nodes.find((n) => n.type === 'Part::Fillet');
    expect(fillet).toBeTruthy();
    const links = fillet!.props.get('EdgeLinks');
    expect(links).toMatchObject({ tag: 'linkSub', base: 'b', subs: ['Edge17'] });
  });

  it('resolves a query variable followed by nth through the plan', () => {
    const { gaps } = runPlan(`const b = cad.box(10, 10, 10)
const q = cad.edges(b)
const e = q.nth(0, { kernel: 'occt' })
const f = cad.fillet(b, { edges: [e], radius: 1 })
`);
    expect(gaps).toBeUndefined();
  });

  it('fails legacy edgeRef/faceRef/topo explicitly as legacy-topology-api', () => {
    for (const callee of ['edgeRef', 'faceRef', 'topo']) {
      const args = callee === 'topo' ? `'edge', b, {"type":"indexed","base":"x","index":0}` : 'b, 1';
      const { gaps, model } = runPlan(`const b = cad.box(10, 10, 10)
const f = cad.fillet(b, { edges: [cad.${callee}(${args})], radius: 1 })
`);
      expect(model, callee).toBeUndefined();
      expect(gaps!.some((g) => g.callee === callee && g.reason.startsWith(`legacy-topology-api:${callee}`)), callee).toBe(true);
    }
  });

  it('fails geometric subshape edgeN used as a topology slot as topology-slot-non-entity', () => {
    const { gaps, model } = runPlan(`const b = cad.box(10, 10, 10)
const f = cad.fillet(b, { edges: [occt.edgeN(b, 1)], radius: 1 })
`);
    expect(model).toBeUndefined();
    expect(gaps!.some((g) => g.callee === 'fillet' && g.reason === 'topology-slot-non-entity:edgeN')).toBe(true);
  });

  it('fails closed when nth omits { kernel: \'occt\' } (faijs 0.57.1 gate)', () => {
    const { gaps, model } = runPlan(`const b = cad.box(10, 10, 10)
const f = cad.fillet(b, { edges: [cad.edges(b).nth(0)], radius: 1 })
`);
    expect(model).toBeUndefined();
    expect(gaps!.some((g) => g.reason === 'nth-kernel-option-required')).toBe(true);
  });

  it('fails old cad.edgeN/faceN/vertexN namespace explicitly (moved to occt.*)', () => {
    for (const callee of ['edgeN', 'faceN', 'vertexN']) {
      const { gaps, model } = runPlan(`const b = cad.box(10, 10, 10)
const e = cad.${callee}(b, 1)
`);
      expect(model, callee).toBeUndefined();
      expect(gaps!.some((g) => g.reason === `topology-subshape-namespace-occt-required:cad.${callee}`), callee).toBe(true);
    }
  });

  it('resolves an OCCT-filtered Selection variable via facts.edgeSelections for a chamfer slot', () => {
    const code = `const b = cad.box(10, 10, 10)
const sel = cad.edges(b, '>Z and %CIRCLE', { kernel: 'occt' })
const c = cad.chamfer(b, { edges: sel, type: 'equal', width: 1 })
`;
    const frontend = analyzeFaijs(code);
    const outputs = [...new Set(frontend.lines.flatMap((l) => l.outputs))];
    const facts = emptyFacts(outputs);
    const selLine = frontend.lines.find((l) => l.callee === 'edges' && l.outputs.includes('sel'))!;
    facts.edgeSelections.set(selLine.id, { selections: [[2, 3]] });
    const model = planFcstd({ frontend, facts });
    const chamfer = model.nodes.find((n) => n.type === 'Part::Chamfer');
    expect(chamfer, JSON.stringify(model.nodes.map((n) => n.type))).toBeTruthy();
    expect(chamfer!.props.get('EdgeLinks')).toMatchObject({ tag: 'linkSub', base: 'b', subs: ['Edge2', 'Edge3'] });
  });

  it('fails closed on wrong entity kind, base mismatch, bad nth index and selectors', () => {
    const cases: [string, string][] = [
      [`const b = cad.box(5, 5, 5)\nconst f = cad.fillet(b, { edges: [cad.faces(b).nth(0, { kernel: 'occt' })], radius: 1 })\n`,
        'entity-ref-kind-mismatch:edge:face'],
      [`const b = cad.box(5, 5, 5)\nconst c = cad.box(5, 5, 5)\nconst f = cad.fillet(b, { edges: [cad.edges(c).nth(0, { kernel: 'occt' })], radius: 1 })\n`,
        'entity-ref-base-mismatch:c'],
      [`const b = cad.box(5, 5, 5)\nconst f = cad.fillet(b, { edges: [cad.edges(b).nth(-1, { kernel: 'occt' })], radius: 1 })\n`,
        'nth-bad-index'],
      [`const b = cad.box(5, 5, 5)\nconst f = cad.fillet(b, { edges: [cad.edges(b, '|Z').nth(0, { kernel: 'occt' })], radius: 1 })\n`,
        'entity-selection-selector-unsupported:edges'],
    ];
    for (const [code, reason] of cases) {
      const { gaps, model } = runPlan(code);
      expect(model, reason).toBeUndefined();
      expect(gaps!.some((g) => g.reason === reason), `${reason}: ${JSON.stringify(gaps)}`).toBe(true);
    }
  });
});
