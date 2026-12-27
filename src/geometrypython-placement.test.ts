/**
 * 011 (2026-12-27): App::GeometryPython (Arch BuildingPart) saved Shape is the
 * world-frame compound of its placed members — truth reads `o.Shape` directly
 * and the saved `.brp` bbox/area equal the truth shape. Its own Document
 * Placement is NOT baked into Shape and the `.brp` header has no top-level
 * Location, so the M8.3 `cad.place` used to re-apply the rotation a second time
 * (size rel 0.016/0.293/0.130). The converter must classify the type as
 * pre-placed (static, convert-time rule — no runtime probe).
 */
import { describe, it, expect } from 'vitest';
import { isWorldFrameShapeObject } from './convert.js';

describe('011: App::GeometryPython placement rule', () => {
  it('treats App::GeometryPython as world-frame (pre-placed)', () => {
    expect(isWorldFrameShapeObject('App::GeometryPython')).toBe(true);
  });

  it('does not classify regular shape carriers as world-frame', () => {
    for (const t of ['Part::Feature', 'Part::FeaturePython', 'Part::Cut', 'Part::MultiFuse', 'PartDesign::Body']) {
      expect(isWorldFrameShapeObject(t)).toBe(false);
    }
  });
});