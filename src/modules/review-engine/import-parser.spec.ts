import { extractRelativeImports, resolveImportCandidates } from './import-parser';

describe('extractRelativeImports', () => {
  it('extracts ES default imports', () => {
    expect(extractRelativeImports("import foo from './foo';")).toEqual(['./foo']);
  });

  it('extracts ES named imports with multiple targets', () => {
    const src = `
      import { a } from './a';
      import { b, c } from "./b/c";
      import * as d from '../d';
    `;
    expect(extractRelativeImports(src).sort()).toEqual(['../d', './a', './b/c']);
  });

  it('ignores package imports (no leading dot)', () => {
    const src = `
      import { Module } from '@nestjs/common';
      import lodash from 'lodash';
      import { local } from './local';
    `;
    expect(extractRelativeImports(src)).toEqual(['./local']);
  });

  it('extracts require() and dynamic import()', () => {
    const src = `
      const x = require('./x');
      const y = await import("./y");
    `;
    expect(extractRelativeImports(src).sort()).toEqual(['./x', './y']);
  });

  it('extracts re-exports', () => {
    expect(extractRelativeImports(`export { x } from './re';`)).toEqual(['./re']);
  });

  it('dedupes repeated targets', () => {
    const src = `
      import { a } from './shared';
      import { b } from './shared';
    `;
    expect(extractRelativeImports(src)).toEqual(['./shared']);
  });
});

describe('resolveImportCandidates', () => {
  it('joins relative import against importing file directory', () => {
    const candidates = resolveImportCandidates('src/a/b.ts', './c');
    expect(candidates).toContain('src/a/c.ts');
    expect(candidates).toContain('src/a/c/index.ts');
  });

  it('handles ../ traversal', () => {
    const candidates = resolveImportCandidates('src/a/b/file.ts', '../helper');
    expect(candidates).toContain('src/a/helper.ts');
  });

  it('preserves explicit extension', () => {
    const candidates = resolveImportCandidates('src/a.ts', './b.ts');
    expect(candidates).toContain('src/b.ts');
  });

  it('handles importer in repo root', () => {
    const candidates = resolveImportCandidates('main.ts', './util');
    expect(candidates).toContain('util.ts');
  });
});
