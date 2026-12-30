import { describe, it, expect } from 'vitest';
import { liftToBodies } from './lift.js';
import type { FcModel, FcNode, FcProp } from './ir.js';
import { fprops } from './xml.js';

function makeNode(name: string, outputVar?: string): FcNode {
  return {
    name,
    type: 'Part::Box',
    statementId: 's1',
    fidelity: 'native',
    props: new Map<string, FcProp>([['Label', fprops.string(name)]]),
    ...(outputVar !== undefined ? { outputVar } : {}),
  };
}

function makeModel(nodes: FcNode[], visible: string[]): FcModel {
  return {
    nodes,
    ledger: { entries: [], gaps: [], visible, params: {} },
  };
}

function byName(model: FcModel, name: string): FcNode | undefined {
  return model.nodes.find((n) => n.name === name);
}

describe('to-fcstd liftToBodies (F4 Body lift)', () => {
  it('wraps a liftable top-level solid in Body/Origin/FeatureBase and rewrites visibility', () => {
    const a = makeNode('a', 'aVar');
    const b = makeNode('b', 'bVar');
    const model = makeModel([a, b], ['a', 'b']);
    const lifted = liftToBodies(model, (n) => n.name === 'a');

    expect(lifted).not.toBe(model);
    expect(lifted.nodes).toHaveLength(model.nodes.length + 10);
    expect(lifted.ledger.visible).toEqual(['b', 'a_Body']);

    // Base node is hidden (visibility ledger also removes it).
    expect(a.props.get('Visibility')).toEqual(fprops.bool(false));
    // Unlifted node is untouched.
    expect(b.props.has('Visibility')).toBe(false);

    const origin = byName(lifted, 'a_Origin')!;
    expect(origin.type).toBe('App::Origin');
    expect(origin.props.get('OriginFeatures')).toEqual(
      fprops.linkList([
        'a_X_Axis', 'a_Y_Axis', 'a_Z_Axis',
        'a_XY_Plane', 'a_XZ_Plane', 'a_YZ_Plane',
        'a_OriginPoint',
      ]),
    );
    expect(byName(lifted, 'a_X_Axis')!.props.get('Role')).toEqual(fprops.string('X_Axis'));
    expect(byName(lifted, 'a_XY_Plane')!.props.get('Role')).toEqual(fprops.string('XY_Plane'));
    expect(byName(lifted, 'a_OriginPoint')!.type).toBe('App::Point');

    const featureBase = byName(lifted, 'a_BaseFeature')!;
    expect(featureBase.type).toBe('PartDesign::FeatureBase');
    expect(featureBase.props.get('BaseFeature')).toEqual(fprops.link('a'));
    expect(featureBase.props.get('_Body')).toEqual(fprops.hiddenLink('a_Body'));
    expect(featureBase.props.get('Suppressed')).toEqual(fprops.bool(false));

    const body = byName(lifted, 'a_Body')!;
    expect(body.type).toBe('PartDesign::Body');
    expect(body.props.get('BaseFeature')).toEqual(fprops.link('a'));
    expect(body.props.get('Group')).toEqual(fprops.linkList(['a_BaseFeature']));
    expect(body.props.get('Origin')).toEqual(fprops.link('a_Origin'));
    expect(body.props.get('Tip')).toEqual(fprops.link('a_BaseFeature'));
    expect(body.props.get('Visibility')).toEqual(fprops.bool(true));
  });

  it('allocates fresh names when generated names collide with existing objects', () => {
    const a = makeNode('a', 'aVar');
    const squatter = makeNode('a_Body');
    const model = makeModel([a, squatter], ['a']);
    const lifted = liftToBodies(model, (n) => n.name === 'a');

    const names = lifted.nodes.map((n) => n.name);
    expect(new Set(names).size).toBe(names.length);
    expect(byName(lifted, 'a_Body')).toBe(squatter);
    const body = byName(lifted, 'a_Body_2')!;
    expect(body.type).toBe('PartDesign::Body');
    expect(byName(lifted, 'a_BaseFeature')).toBeDefined();
    expect(lifted.ledger.visible).toEqual(['a_Body_2']);
  });

  it('never lifts nodes without an outputVar and does not invoke the predicate for them', () => {
    const seen: string[] = [];
    const model = makeModel([makeNode('datum')], ['datum']);
    const out = liftToBodies(model, (n) => {
      seen.push(n.name);
      return true;
    });
    expect(out).toBe(model);
    expect(seen).toEqual([]);
  });

  it('returns the same model object when nothing is liftable', () => {
    const a = makeNode('a', 'aVar');
    const model = makeModel([a], ['aVar']);
    const out = liftToBodies(model, () => false);
    expect(out).toBe(model);
    expect(a.props.has('Visibility')).toBe(false);
  });
});