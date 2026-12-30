import { afterEach, describe, it, expect } from 'vitest';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { corpusRoot, corpusPath } from './corpus-root.js';

describe('corpus-root (fixtures/library default + env overrides)', () => {
  const savedPrimary = process.env.FAIJS_FCSTD_CORPUS;
  const savedAlias = process.env.FAIJS_CORPUS;

  afterEach(() => {
    if (savedPrimary === undefined) delete process.env.FAIJS_FCSTD_CORPUS;
    else process.env.FAIJS_FCSTD_CORPUS = savedPrimary;
    if (savedAlias === undefined) delete process.env.FAIJS_CORPUS;
    else process.env.FAIJS_CORPUS = savedAlias;
  });

  it('defaults to the in-repo fixtures/library directory', () => {
    delete process.env.FAIJS_FCSTD_CORPUS;
    delete process.env.FAIJS_CORPUS;
    const root = corpusRoot();
    expect(root.endsWith(join('fixtures', 'library'))).toBe(true);
    expect(existsSync(root)).toBe(true);
  });

  it('FAIJS_FCSTD_CORPUS overrides the default', () => {
    process.env.FAIJS_FCSTD_CORPUS = join('C:', 'external', 'corpus');
    delete process.env.FAIJS_CORPUS;
    expect(corpusRoot()).toBe(join('C:', 'external', 'corpus'));
  });

  it('FAIJS_CORPUS is accepted as a legacy alias', () => {
    delete process.env.FAIJS_FCSTD_CORPUS;
    process.env.FAIJS_CORPUS = join('D:', 'legacy-corpus');
    expect(corpusRoot()).toBe(join('D:', 'legacy-corpus'));
  });

  it('FAIJS_FCSTD_CORPUS takes precedence over the alias', () => {
    process.env.FAIJS_FCSTD_CORPUS = join('C:', 'primary');
    process.env.FAIJS_CORPUS = join('D:', 'legacy');
    expect(corpusRoot()).toBe(join('C:', 'primary'));
  });

  it('corpusPath resolves relative names below corpusRoot', () => {
    process.env.FAIJS_FCSTD_CORPUS = join('C:', 'corpus');
    delete process.env.FAIJS_CORPUS;
    expect(corpusPath(join('library', '008.FCStd'))).toBe(join('C:', 'corpus', 'library', '008.FCStd'));
  });
});