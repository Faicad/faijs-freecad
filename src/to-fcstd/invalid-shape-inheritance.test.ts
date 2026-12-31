import { describe, expect, it } from 'vitest';
import { invalidShapesToReject, type InvalidShapeLineLike } from './invalid-shape-inheritance.js';

const line = (callee: string, outputs: string[], refs: string[] = [], receiver?: string): InvalidShapeLineLike => ({
  callee, outputs, refs, receiver,
});

describe('invalidShapesToReject', () => {
  it('豁免外部导入及其镜像/布尔派生结果继承的 invalid 旗标', () => {
    const shapes = new Map<string, { invalid?: boolean }>([
      ['Imported', { invalid: true }],
      ['Mirror', { invalid: true }],
      ['Cut', { invalid: true }],
    ]);
    const lines = [
      line('import_brep', ['Imported']),
      line('mirror', ['Mirror'], ['Imported']),
      line('boolean', ['Cut'], ['Imported', 'Tool']),
    ];
    expect(invalidShapesToReject(shapes, lines)).toEqual([]);
  });

  it('源输入都有效时仍拦截内核生成的 invalid 形状', () => {
    const shapes = new Map<string, { invalid?: boolean }>([
      ['Box', { invalid: false }],
      ['Cut', { invalid: true }],
    ]);
    const lines = [
      line('box', ['Box']),
      line('boolean', ['Cut'], ['Box']),
    ];
    expect(invalidShapesToReject(shapes, lines)).toEqual(['Cut']);
  });

  it('链条中任意一环经由无效导入传来时递归豁免', () => {
    const shapes = new Map<string, { invalid?: boolean }>([
      ['Imported', { invalid: true }],
      ['Fillet', { invalid: true }],
      ['Cut', { invalid: true }],
    ]);
    const lines = [
      line('import_brep', ['Imported']),
      line('fillet', ['Fillet'], ['Imported']),
      line('boolean', ['Cut'], ['Fillet', 'Tool']),
    ];
    expect(invalidShapesToReject(shapes, lines)).toEqual([]);
  });

  it('compound/clone 仍保持既有豁免，未解释的 derived invalid 会被拦截', () => {
    const shapes = new Map<string, { invalid?: boolean }>([
      ['Imported', { invalid: true }],
      ['Compound', { invalid: true }],
      ['Clone', { invalid: true }],
      ['Synthesized', { invalid: true }],
    ]);
    const lines = [
      line('import_brep', ['Imported']),
      line('compound', ['Compound'], ['Imported']),
      line('clone', ['Clone'], ['Imported']),
      line('boolean', ['Synthesized'], ['ValidInput']),
    ];
    expect(invalidShapesToReject(shapes, lines)).toEqual(['Synthesized']);
  });
});
