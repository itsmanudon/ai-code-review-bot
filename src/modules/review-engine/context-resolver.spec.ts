import { ConfigService } from '@nestjs/config';
import { GithubContentService } from '../github/github-content.service';
import { PullRequestContext } from '../github/types';
import { ContextResolver } from './context-resolver';

function makeCtx(files: PullRequestContext['files']): PullRequestContext {
  return {
    owner: 'acme',
    repo: 'app',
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

function stubConfig(overrides: Record<string, unknown> = {}): ConfigService {
  return {
    get: jest.fn((key: string, def: unknown) => {
      const base = { CONTEXT_AWARE_REVIEW_ENABLED: 'true', CONTEXT_FILES_MAX: 5 };
      return { ...base, ...overrides }[key] ?? def;
    }),
  } as unknown as ConfigService;
}

function mockContent(responses: Record<string, string | null>): GithubContentService {
  return {
    getFileContent: jest.fn(async (req: { path: string }) => responses[req.path] ?? null),
  } as unknown as GithubContentService;
}

describe('ContextResolver', () => {
  it('parses imports from modified files and fetches each at head_sha', async () => {
    const ctx = makeCtx([
      {
        path: 'src/feed.ts',
        status: 'modified',
        additions: 5,
        deletions: 1,
        patch: `+import { Cache } from './cache';\n+import { db } from './db';`,
      },
    ]);
    const content = mockContent({
      'src/cache.ts': 'export class Cache {}',
      'src/db.ts': 'export const db = {};',
    });
    const resolver = new ContextResolver(content, stubConfig());

    const result = await resolver.resolve(ctx, 99, 40_000);

    expect(result.files.map((f) => f.path).sort()).toEqual(['src/cache.ts', 'src/db.ts']);
    expect(result.files[0].content.length).toBeGreaterThan(0);
  });

  it('excludes paths that are already part of the PR', async () => {
    const ctx = makeCtx([
      {
        path: 'src/feed.ts',
        status: 'modified',
        additions: 1,
        deletions: 1,
        patch: `+import { Cache } from './cache';`,
      },
      {
        path: 'src/cache.ts',
        status: 'modified',
        additions: 1,
        deletions: 0,
        patch: '+// touched',
      },
    ]);
    const content = mockContent({});
    const getContent = content.getFileContent as jest.Mock;
    const resolver = new ContextResolver(content, stubConfig());

    const result = await resolver.resolve(ctx, 1, 40_000);

    expect(result.files).toHaveLength(0);
    expect(getContent).not.toHaveBeenCalled();
  });

  it('respects CONTEXT_FILES_MAX', async () => {
    const ctx = makeCtx([
      {
        path: 'src/feed.ts',
        status: 'modified',
        additions: 1,
        deletions: 0,
        patch: `+import { a } from './a';\n+import { b } from './b';\n+import { c } from './c';`,
      },
    ]);
    const content = mockContent({
      'src/a.ts': 'export const a = 1;',
      'src/b.ts': 'export const b = 2;',
      'src/c.ts': 'export const c = 3;',
    });
    const resolver = new ContextResolver(content, stubConfig({ CONTEXT_FILES_MAX: 2 }));

    const result = await resolver.resolve(ctx, 1, 40_000);
    expect(result.files).toHaveLength(2);
  });

  it('stops fetching when the token budget would be exceeded', async () => {
    const ctx = makeCtx([
      {
        path: 'src/feed.ts',
        status: 'modified',
        additions: 1,
        deletions: 0,
        patch: `+import { big } from './big';\n+import { small } from './small';`,
      },
    ]);
    const content = mockContent({
      // 12k tokens of content (12k * 4 chars). Budget per chunk = 1000 → context cap = 300. Skip.
      'src/big.ts': 'x'.repeat(48_000),
      'src/small.ts': 'export const small = 1;',
    });
    const resolver = new ContextResolver(content, stubConfig());

    const result = await resolver.resolve(ctx, 1, 1000);
    expect(result.files.map((f) => f.path)).toEqual(['src/small.ts']);
    expect(result.unresolved).toContain('src/big.ts');
  });

  it('handles 404s for moved/missing files gracefully', async () => {
    const ctx = makeCtx([
      {
        path: 'src/feed.ts',
        status: 'modified',
        additions: 1,
        deletions: 0,
        patch: `+import { gone } from './gone';`,
      },
    ]);
    const content = mockContent({}); // every fetch returns null
    const resolver = new ContextResolver(content, stubConfig());

    const result = await resolver.resolve(ctx, 1, 40_000);
    expect(result.files).toHaveLength(0);
    expect(result.unresolved.length).toBeGreaterThan(0);
  });

  it('is disabled when CONTEXT_AWARE_REVIEW_ENABLED=false', async () => {
    const ctx = makeCtx([
      {
        path: 'src/feed.ts',
        status: 'modified',
        additions: 1,
        deletions: 0,
        patch: `+import { x } from './x';`,
      },
    ]);
    const content = mockContent({ 'src/x.ts': 'export const x = 1;' });
    const getContent = content.getFileContent as jest.Mock;
    const resolver = new ContextResolver(
      content,
      stubConfig({ CONTEXT_AWARE_REVIEW_ENABLED: 'false' }),
    );

    const result = await resolver.resolve(ctx, 1, 40_000);
    expect(result.files).toHaveLength(0);
    expect(getContent).not.toHaveBeenCalled();
  });
});
