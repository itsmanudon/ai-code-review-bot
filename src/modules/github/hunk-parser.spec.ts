import { isLineInPatch, parseNewHunkRanges } from './hunk-parser';

describe('parseNewHunkRanges', () => {
  it('returns [] for empty/undefined input', () => {
    expect(parseNewHunkRanges(undefined)).toEqual([]);
    expect(parseNewHunkRanges('')).toEqual([]);
  });

  it('parses a single-line hunk header (no count)', () => {
    expect(parseNewHunkRanges('@@ -1 +5 @@\n+a')).toEqual([{ start: 5, end: 5 }]);
  });

  it('parses a multi-line hunk header', () => {
    expect(parseNewHunkRanges('@@ -1,3 +5,10 @@\n context')).toEqual([{ start: 5, end: 14 }]);
  });

  it('parses multiple hunks', () => {
    const patch = '@@ -1,3 +1,3 @@\n a\n@@ -10,2 +12,4 @@\n b';
    expect(parseNewHunkRanges(patch)).toEqual([
      { start: 1, end: 3 },
      { start: 12, end: 15 },
    ]);
  });
});

describe('isLineInPatch', () => {
  const patch = '@@ -1,3 +5,10 @@\n+a\n@@ -50,2 +100,5 @@\n+b';

  it('accepts lines inside a hunk', () => {
    expect(isLineInPatch(patch, 5)).toBe(true);
    expect(isLineInPatch(patch, 14)).toBe(true);
    expect(isLineInPatch(patch, 100)).toBe(true);
  });

  it('rejects lines outside every hunk', () => {
    expect(isLineInPatch(patch, 4)).toBe(false);
    expect(isLineInPatch(patch, 15)).toBe(false);
    expect(isLineInPatch(patch, 99)).toBe(false);
    expect(isLineInPatch(patch, 105)).toBe(false);
  });

  it('rejects all lines when patch is missing', () => {
    expect(isLineInPatch(undefined, 1)).toBe(false);
  });
});
