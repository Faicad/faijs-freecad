import { describe, it, expect } from 'vitest';
import {
  STRUCTURAL_TYPES,
  STRUCTURAL_TYPES_EXTENDED,
  isFemStructural,
  isDrawingStructural,
  isNonModelingType,
} from './structural-types.js';

describe('structural-types (single source of truth for non-modeling FCStd types)', () => {
  it('classifies every enumerated structural and extended type as non-modeling', () => {
    for (const t of STRUCTURAL_TYPES) expect(isNonModelingType(t), t).toBe(true);
    for (const t of STRUCTURAL_TYPES_EXTENDED) expect(isNonModelingType(t), t).toBe(true);
  });

  it('keeps the documented datum/container representatives in the base set', () => {
    for (const t of [
      'PartDesign::Body',
      'App::Origin',
      'App::Plane',
      'App::Line',
      'PartDesign::Plane',
      'PartDesign::Point',
      'Part::DatumPoint',
      'Part::Plane',
      'TechDraw::DrawPage',
      'Spreadsheet::Sheet',
      'App::VarSet',
    ]) {
      expect(STRUCTURAL_TYPES.has(t), t).toBe(true);
    }
  });

  it('keeps the documented assembly/annotation representatives in the extended set', () => {
    for (const t of [
      'App::Link',
      'Assembly::AssemblyObject',
      'App::LinkGroup',
      'App::MeasureDistance',
      'Measure::MeasureLength',
      'Image::ImagePlane',
      'Mesh::Feature',
    ]) {
      expect(STRUCTURAL_TYPES_EXTENDED.has(t), t).toBe(true);
    }
  });

  it('treats the whole Fem:: namespace as structural simulation data', () => {
    expect(isFemStructural('Fem::ConstraintFixed')).toBe(true);
    expect(isFemStructural('Fem::FemMesh')).toBe(true);
    expect(isFemStructural('Fem')).toBe(false);
    expect(isFemStructural('PartDesign::FemThing')).toBe(false);
  });

  it('treats the TechDraw:: and Drawing:: namespaces as drawing output', () => {
    expect(isDrawingStructural('TechDraw::DrawViewSection')).toBe(true);
    expect(isDrawingStructural('Drawing::DrawViewPart')).toBe(true);
    expect(isDrawingStructural('TechDraw')).toBe(false);
    expect(isDrawingStructural('Drawing')).toBe(false);
  });

  it('never classifies modeling feature types as non-modeling', () => {
    for (const t of [
      'Part::Box',
      'Part::Cylinder',
      'Part::Fillet',
      'Part::Mirroring',
      'PartDesign::Pad',
      'PartDesign::Pocket',
      'PartDesign::Revolution',
      'PartDesign::Groove',
      'PartDesign::AdditiveSphere',
      'Sketcher::SketchObject',
    ]) {
      expect(isNonModelingType(t), t).toBe(false);
    }
  });
});