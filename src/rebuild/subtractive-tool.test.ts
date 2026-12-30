import { describe, expect, it } from 'vitest';
import { computeSubtractiveToolPlans } from './subtractive-tool.js';
import type { FcstdObject, FcstdProperty } from '../document.js';
import type { AnalyticKernel } from './brep-analytic.js';

function propLeaf(tag: string, attrs: Record<string, string>): FcstdProperty {
  return { name: tag, type: '', tagName: tag, children: [], valueXml: '', valueText: '', attributes: attrs };
}
function prop(name: string, childTag: string, attrs: Record<string, string>): [string, FcstdProperty] {
  return [name, {
    name, type: '', tagName: 'Property',
    children: [propLeaf(childTag, attrs)], valueXml: '', valueText: '', attributes: {},
  }];
}
function makeObjects(): FcstdObject[] {
  const base: FcstdObject = {
    type: 'Part::Feature', name: 'Base',
    properties: new Map([prop('Shape', 'Part', { file: 'base.brp' })]),
  };
  const hole: FcstdObject = {
    type: 'PartDesign::Hole', name: 'Hole001',
    properties: new Map([
      prop('BaseFeature', 'Link', { value: 'Base' }),
      prop('Shape', 'Part', { file: 'hole.brp' }),
    ]),
  };
  return [base, hole];
}
function fakeKernel(seen: string[]): AnalyticKernel {
  const handles = new Map<number, string>();
  let next = 1;
  return {
    fromBREP: (text: string) => {
      seen.push(text.slice(0, 20));
      const h = next++;
      handles.set(h, text);
      return h;
    },
    getVolume: (h: number) => (handles.get(h) === 'base.brp' ? 100 : handles.get(h) === 'hole.brp' ? 90 : 10),
    cut: () => 99,
    toBREP: () => 'TShapes 1\n',
    release: () => undefined,
  } as unknown as AnalyticKernel;
}

describe('P1-8 subtractive tool plan size budget', () => {
  it('still attempts kernel planning for mid-size accumulated shapes (<=4000 TShapes)', () => {
    const seen: string[] = [];
    const memberText = (f: string) =>
      f === 'base.brp' ? 'TShapes 2500\n' : f === 'hole.brp' ? 'TShapes 2500\n' : undefined;
    computeSubtractiveToolPlans(fakeKernel(seen), makeObjects(), memberText);
    // Both base and result BRPs were handed to the kernel (not skipped as too-complex).
    expect(seen.filter((s) => s.startsWith('TShapes 2500')).length).toBeGreaterThanOrEqual(2);
  });

  it('skips only truly oversized TShape shapes (>4000)', () => {
    const seen: string[] = [];
    const memberText = (f: string) =>
      f === 'base.brp' ? 'TShapes 4500\n' : f === 'hole.brp' ? 'TShapes 4500\n' : undefined;
    const plans = computeSubtractiveToolPlans(fakeKernel(seen), makeObjects(), memberText);
    expect(seen).toEqual([]);
    expect(plans.size).toBe(0);
  });
});