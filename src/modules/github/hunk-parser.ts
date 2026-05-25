/**
 * Parses a unified diff patch and reports whether a given line in the NEW file
 * (right side) appears inside any hunk. GitHub's review-comments API rejects
 * comments on lines outside the diff hunks; callers demote those findings to
 * the summary section rather than send them.
 *
 * Hunk header shape: `@@ -<oldStart>,<oldCount> +<newStart>,<newCount> @@ ...`
 */
const HUNK_HEADER = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/;

export interface HunkRange {
  start: number;
  end: number; // inclusive
}

export function parseNewHunkRanges(patch: string | undefined): HunkRange[] {
  if (!patch) return [];
  const ranges: HunkRange[] = [];
  for (const line of patch.split('\n')) {
    const m = HUNK_HEADER.exec(line);
    if (!m) continue;
    const start = Number(m[1]);
    const count = m[2] !== undefined ? Number(m[2]) : 1;
    if (Number.isFinite(start) && count > 0) {
      ranges.push({ start, end: start + count - 1 });
    }
  }
  return ranges;
}

export function isLineInPatch(patch: string | undefined, line: number): boolean {
  return parseNewHunkRanges(patch).some((r) => line >= r.start && line <= r.end);
}
