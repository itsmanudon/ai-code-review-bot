import { ChangedFile, PullRequestContext } from '../github/types';
import { ReviewChunker, estimateTokens } from './chunker';

function ctx(files: ChangedFile[]): PullRequestContext {
  return {
    owner: 'o',
    repo: 'r',
    prNumber: 1,
    metadata: {
      title: '',
      body: '',
      author: 'octocat',
      draft: false,
      baseSha: 'b'.repeat(40),
      headSha: 'h'.repeat(40),
      baseRef: 'main',
      headRef: 'feat',
    },
    files,
    totalFiles: files.length,
    truncated: false,
  };
}

function makeFile(path: string, patchSize: number, opts: Partial<ChangedFile> = {}): ChangedFile {
  return {
    path,
    status: 'modified',
    additions: 1,
    deletions: 1,
    patch: 'x'.repeat(patchSize),
    ...opts,
  };
}

describe('ReviewChunker', () => {
  let chunker: ReviewChunker;
  beforeEach(() => {
    chunker = new ReviewChunker();
  });

  it('skips generated files (lockfiles, dist, min, snapshots)', () => {
    const result = chunker.chunk(
      ctx([
        makeFile('package-lock.json', 1000),
        makeFile('yarn.lock', 1000),
        makeFile('dist/index.js', 1000),
        makeFile('build/main.css', 1000),
        makeFile('vendor/lib.go', 1000),
        makeFile('foo.min.js', 1000),
        makeFile('test.snap', 1000),
        makeFile('src/real.ts', 1000),
      ]),
    );
    expect(result.skipped.sort()).toEqual([
      'build/main.css',
      'dist/index.js',
      'foo.min.js',
      'package-lock.json',
      'test.snap',
      'vendor/lib.go',
      'yarn.lock',
    ]);
    expect(result.chunks.flatMap((c) => c.files.map((f) => f.path))).toEqual(['src/real.ts']);
  });

  it('skips files with no patch (binary / unavailable)', () => {
    const result = chunker.chunk(
      ctx([makeFile('img.png', 0, { patch: undefined }), makeFile('src/a.ts', 100)]),
    );
    expect(result.skipped).toContain('img.png');
    expect(result.chunks).toHaveLength(1);
    expect(result.chunks[0].files[0].path).toBe('src/a.ts');
  });

  it('skips pure renames (0 additions, 0 deletions)', () => {
    const result = chunker.chunk(
      ctx([
        makeFile('new.ts', 50, {
          status: 'renamed',
          previousPath: 'old.ts',
          additions: 0,
          deletions: 0,
        }),
      ]),
    );
    expect(result.skipped).toContain('new.ts');
    expect(result.chunks).toHaveLength(0);
  });

  it('packs small files into a single chunk', () => {
    const files = Array.from({ length: 20 }, (_, i) => makeFile(`f${i}.ts`, 1000));
    const result = chunker.chunk(ctx(files));
    expect(result.chunks).toHaveLength(1);
    expect(result.chunks[0].files).toHaveLength(20);
  });

  it('splits into multiple chunks when total exceeds the budget', () => {
    // 6 files at ~80k chars each → ~20k tokens → only 1–2 per ~40k chunk.
    const files = Array.from({ length: 6 }, (_, i) => makeFile(`f${i}.ts`, 80_000));
    const result = chunker.chunk(ctx(files));
    expect(result.chunks.length).toBeGreaterThan(1);
    // No file split across chunks.
    const all = result.chunks.flatMap((c) => c.files.map((f) => f.path));
    expect(new Set(all).size).toBe(6);
  });

  it('flags oversized files (exceed budget alone) but still emits them', () => {
    const result = chunker.chunk(
      ctx([
        makeFile('big.ts', 200_000), // ~50k tokens, over budget
        makeFile('small.ts', 1000),
      ]),
    );
    expect(result.oversized).toEqual(['big.ts']);
    const all = result.chunks.flatMap((c) => c.files.map((f) => f.path));
    expect(all).toContain('big.ts');
    expect(all).toContain('small.ts');
  });

  it('is deterministic — same input yields same chunking', () => {
    const files = Array.from({ length: 10 }, (_, i) => makeFile(`f${i}.ts`, 10_000 + i * 100));
    const a = chunker.chunk(ctx(files));
    const b = chunker.chunk(ctx(files));
    expect(a.chunks.map((c) => c.files.map((f) => f.path))).toEqual(
      b.chunks.map((c) => c.files.map((f) => f.path)),
    );
  });
});

describe('estimateTokens', () => {
  it('returns 0 for empty/undefined', () => {
    expect(estimateTokens(undefined)).toBe(0);
    expect(estimateTokens('')).toBe(0);
  });

  it('rough chars/4 estimate', () => {
    expect(estimateTokens('abcd')).toBe(1);
    expect(estimateTokens('a'.repeat(400))).toBe(100);
  });
});
