import { describe, it, expect } from 'vitest';
import { pruneSourceToVars, hasTopLevelDeclarations } from './source-prune.js';

describe('source-prune (N10 dependency-closure source pruning)', () => {
  const source = [
    "import { cad } from '@faicad/faijs';",
    'const a = cad.box(1, 1, 1);',
    'const b = cad.fillet(a, { radius: 1 });',
    'const c = cad.union(b, a);',
    'const dead = cad.box(2, 2, 2);',
    'dead.keep();',
    'c.keep(); // keep the live terminal',
    'const unused = cad.cylinder(1, 1);',
    '',
  ].join('\n');

  it('keeps the transitive closure of needed declarations and drops unrelated ones', () => {
    const out = pruneSourceToVars(source, new Set(['c']));
    expect(out).not.toBeNull();
    if (out === null) return;
    expect(out).toContain("import { cad } from '@faicad/faijs';");
    expect(out).toContain('const a = cad.box(1, 1, 1);');
    expect(out).toContain('const b = cad.fillet(a, { radius: 1 });');
    expect(out).toContain('const c = cad.union(b, a);');
    expect(out).toContain('c.keep(); // keep the live terminal');
    expect(out).not.toContain('const dead');
    expect(out).not.toContain('dead.keep();');
    expect(out).not.toContain('const unused');
  });

  it('keeps only the requested terminal when its dependency chain is disjoint', () => {
    const out = pruneSourceToVars(source, new Set(['unused']));
    expect(out).not.toBeNull();
    if (out === null) return;
    expect(out).toContain('const unused = cad.cylinder(1, 1);');
    expect(out).not.toContain('const a =');
    expect(out).not.toContain('const c =');
    expect(out).not.toContain('c.keep();');
  });

  it('does not treat identifiers inside string literals as dependencies', () => {
    const src = [
      'const a = cad.box(1, 1, 1);',
      'const dead = cad.box(2, 2, 2);',
      'const c = cad.label(a, "dead");',
      '',
    ].join('\n');
    const out = pruneSourceToVars(src, new Set(['c']));
    expect(out).not.toBeNull();
    if (out === null) return;
    expect(out).toContain('const a =');
    expect(out).toContain('const c =');
    expect(out).not.toContain('const dead');
  });

  it('handles self-references without looping or dropping the declaration', () => {
    const out = pruneSourceToVars('const a = cad.place(a);\n', new Set(['a']));
    expect(out).toBe('const a = cad.place(a);\n');
  });

  it('keeps non-declaration lines even when no declaration is needed', () => {
    const out = pruneSourceToVars(source, new Set(['ghost']));
    expect(out).not.toBeNull();
    if (out === null) return;
    expect(out).not.toContain('const a =');
    expect(out).not.toContain('const c =');
    expect(out).toContain("import { cad } from '@faicad/faijs';");
  });

  it('returns null conservatively when any declaration is multi-line', () => {
    expect(pruneSourceToVars('const a = cad.union(\n  1,\n);\n', new Set(['a']))).toBeNull();
  });

  it('returns null when a single-line declaration is missing its semicolon', () => {
    expect(pruneSourceToVars('const a = cad.box(1, 1, 1)\n', new Set(['a']))).toBeNull();
  });

  it('accepts a trailing line comment after the semicolon', () => {
    const out = pruneSourceToVars('const a = cad.box(1, 1, 1); // box\n', new Set(['a']));
    expect(out).toBe('const a = cad.box(1, 1, 1); // box\n');
  });

  it('hasTopLevelDeclarations requires a top-level single-line declaration for every name', () => {
    expect(hasTopLevelDeclarations(source, ['a', 'b', 'c'])).toBe(true);
    expect(hasTopLevelDeclarations(source, ['a', 'ghost'])).toBe(false);
    expect(hasTopLevelDeclarations('  const a = 1;\n', ['a'])).toBe(false);
    expect(hasTopLevelDeclarations('const a = 1;\nlet b = 2;\n', ['a', 'b'])).toBe(true);
  });
});