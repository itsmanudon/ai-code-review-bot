import { renderUserPrompt, REVIEW_OUTPUT_SCHEMA, SYSTEM_PROMPT, PROMPT_VERSION } from './prompt';
import { reviewSchema } from './types';

describe('SYSTEM_PROMPT', () => {
  it('declares the severity rubric', () => {
    expect(SYSTEM_PROMPT).toMatch(/blocker:/);
    expect(SYSTEM_PROMPT).toMatch(/concern:/);
    expect(SYSTEM_PROMPT).toMatch(/nit:/);
  });

  it('forbids style nits and praise filler', () => {
    expect(SYSTEM_PROMPT).toMatch(/linter or formatter/);
    expect(SYSTEM_PROMPT).toMatch(/Don't praise/);
  });

  it('embeds the prompt version', () => {
    expect(SYSTEM_PROMPT).toContain(PROMPT_VERSION);
  });
});

describe('renderUserPrompt', () => {
  const metadata = {
    title: 'Fix N+1 in feed',
    body: 'Adds caching.',
    author: 'octocat',
    draft: false,
    baseSha: 'b'.repeat(40),
    headSha: 'h'.repeat(40),
    baseRef: 'main',
    headRef: 'feature',
  };

  const file = {
    path: 'src/feed.ts',
    status: 'modified' as const,
    additions: 3,
    deletions: 1,
    patch: '@@ -1 +1,3 @@\n+cached',
  };

  it('includes PR metadata in the first chunk only', () => {
    const first = renderUserPrompt({
      metadata,
      files: [file],
      chunkIndex: 0,
      totalChunks: 2,
    });
    expect(first).toContain('Title: Fix N+1 in feed');
    expect(first).toContain('Description:');
    expect(first).toContain('Chunk 1 of 2');

    const second = renderUserPrompt({
      metadata,
      files: [file],
      chunkIndex: 1,
      totalChunks: 2,
    });
    expect(second).not.toContain('Title:');
    expect(second).toContain('Chunk 2 of 2');
  });

  it('renders patch under a diff fence', () => {
    const rendered = renderUserPrompt({
      metadata,
      files: [file],
      chunkIndex: 0,
      totalChunks: 1,
    });
    expect(rendered).toMatch(/```diff/);
    expect(rendered).toContain('+cached');
  });

  it('flags binary / missing patches without crashing', () => {
    const rendered = renderUserPrompt({
      metadata,
      files: [{ ...file, patch: undefined }],
      chunkIndex: 0,
      totalChunks: 1,
    });
    expect(rendered).toContain('(no patch available');
  });

  it('reports skipped files on the first chunk', () => {
    const rendered = renderUserPrompt({
      metadata,
      files: [file],
      chunkIndex: 0,
      totalChunks: 1,
      skippedFiles: ['package-lock.json', 'dist/foo.js'],
    });
    expect(rendered).toContain('Files skipped from review');
    expect(rendered).toContain('2');
  });
});

describe('REVIEW_OUTPUT_SCHEMA', () => {
  it('is strict (additionalProperties: false at every object level)', () => {
    expect(REVIEW_OUTPUT_SCHEMA.additionalProperties).toBe(false);
    expect(REVIEW_OUTPUT_SCHEMA.properties.findings.items.additionalProperties).toBe(false);
  });

  it('enumerates severities and categories matching the runtime schema', () => {
    const itemProps = REVIEW_OUTPUT_SCHEMA.properties.findings.items.properties;
    expect([...itemProps.severity.enum].sort()).toEqual(['blocker', 'concern', 'nit']);
    expect([...itemProps.category.enum].sort()).toEqual([
      'bug',
      'docs',
      'maintainability',
      'perf',
      'security',
      'tests',
    ]);
  });
});

describe('reviewSchema (Zod)', () => {
  it('accepts a well-formed review', () => {
    const result = reviewSchema.safeParse({
      summary: 'looks fine',
      findings: [
        {
          file: 'a.ts',
          line: 7,
          severity: 'concern',
          category: 'bug',
          message: 'off-by-one',
        },
      ],
      overall_recommendation: 'comment',
    });
    expect(result.success).toBe(true);
  });

  it('rejects unknown severities', () => {
    const result = reviewSchema.safeParse({
      summary: '',
      findings: [{ file: 'a.ts', line: 1, severity: 'critical', category: 'bug', message: 'x' }],
      overall_recommendation: 'comment',
    });
    expect(result.success).toBe(false);
  });

  it('rejects non-positive line numbers', () => {
    const result = reviewSchema.safeParse({
      summary: '',
      findings: [{ file: 'a.ts', line: 0, severity: 'nit', category: 'docs', message: 'x' }],
      overall_recommendation: 'comment',
    });
    expect(result.success).toBe(false);
  });
});
