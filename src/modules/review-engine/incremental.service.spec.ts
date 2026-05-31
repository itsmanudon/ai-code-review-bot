import { ConfigService } from '@nestjs/config';
import { Finding, Review } from '@prisma/client';
import { GithubPrService } from '../github/github-pr.service';
import { ChangedFile, PullRequestContext } from '../github/types';
import { IncrementalReviewService } from './incremental.service';

function fullCtx(files: ChangedFile[], headSha = 'h'.repeat(40)): PullRequestContext {
  return {
    owner: 'acme',
    repo: 'app',
    prNumber: 7,
    metadata: {
      title: 't',
      body: 'b',
      author: 'octocat',
      draft: false,
      baseSha: 'b'.repeat(40),
      headSha,
      baseRef: 'main',
      headRef: 'feat',
    },
    files,
    totalFiles: files.length,
    truncated: false,
  };
}

function priorReview(
  headSha: string,
  findings: Array<Partial<Finding>>,
): Review & { findings: Finding[] } {
  return {
    id: 'r1',
    installationId: BigInt(99),
    owner: 'acme',
    repo: 'app',
    prNumber: 7,
    headSha,
    promptVersion: 'v1',
    model: 'm',
    status: 'completed' as const,
    startedAt: new Date(),
    finishedAt: new Date(),
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    costUsd: { toFixed: () => '0' } as never,
    outcome: 'comment' as const,
    skipReason: null,
    failureReason: null,
    personas: [],
    githubReviewId: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    findings: findings.map(
      (f, i): Finding => ({
        id: `f${i}`,
        reviewId: 'r1',
        filePath: 'src/x.ts',
        lineNumber: 1,
        severity: 'concern' as const,
        category: 'bug' as const,
        persona: null,
        message: 'something',
        suggestion: null,
        githubCommentId: null,
        createdAt: new Date(),
        ...f,
      }),
    ),
  };
}

function file(path: string, opts: Partial<ChangedFile> = {}): ChangedFile {
  return {
    path,
    status: 'modified',
    additions: 1,
    deletions: 0,
    patch: '@@\n+x',
    ...opts,
  };
}

function stubConfig(enabled = 'true'): ConfigService {
  return {
    get: jest.fn((key: string, def: unknown) =>
      key === 'INCREMENTAL_REVIEW_ENABLED' ? enabled : def,
    ),
  } as unknown as ConfigService;
}

function stubPrService(deltaFiles: ChangedFile[] = []): GithubPrService {
  return {
    compareCommits: jest.fn().mockResolvedValue({
      files: deltaFiles,
      totalFiles: deltaFiles.length,
      truncated: false,
    }),
  } as unknown as GithubPrService;
}

describe('IncrementalReviewService', () => {
  it('falls back to full review when there is no prior review', async () => {
    const svc = new IncrementalReviewService(stubPrService(), stubConfig());
    const result = await svc.plan(fullCtx([file('src/a.ts')]), 99, null);
    expect(result.useIncremental).toBe(false);
    expect(result.carriedForward).toHaveLength(0);
  });

  it('falls back when head SHA is unchanged (no new commits)', async () => {
    const sha = 'h'.repeat(40);
    const svc = new IncrementalReviewService(stubPrService(), stubConfig());
    const result = await svc.plan(fullCtx([file('src/a.ts')], sha), 99, priorReview(sha, []));
    expect(result.useIncremental).toBe(false);
    expect(result.reason).toMatch(/unchanged/);
  });

  it('falls back when the feature is disabled via env', async () => {
    const svc = new IncrementalReviewService(stubPrService(), stubConfig('false'));
    const result = await svc.plan(
      fullCtx([file('src/a.ts')], 'h'.repeat(40)),
      99,
      priorReview('p'.repeat(40), []),
    );
    expect(result.useIncremental).toBe(false);
    expect(result.reason).toMatch(/disabled/);
  });

  it('narrows the context to delta files and carries forward findings on unchanged files', async () => {
    const ctx = fullCtx([file('src/a.ts'), file('src/b.ts'), file('src/c.ts')], 'h'.repeat(40));
    const prior = priorReview('p'.repeat(40), [
      { filePath: 'src/a.ts', lineNumber: 10, message: 'in delta' },
      { filePath: 'src/b.ts', lineNumber: 20, message: 'untouched' },
      { filePath: 'src/c.ts', lineNumber: 30, message: 'untouched two' },
    ]);
    // Only src/a.ts changed in the delta.
    const prService = stubPrService([file('src/a.ts')]);
    const svc = new IncrementalReviewService(prService, stubConfig());

    const result = await svc.plan(ctx, 99, prior);

    expect(result.useIncremental).toBe(true);
    expect(result.ctx.files.map((f) => f.path)).toEqual(['src/a.ts']);
    expect(result.carriedForward.map((f) => f.message).sort()).toEqual([
      'untouched',
      'untouched two',
    ]);
    expect(prService.compareCommits).toHaveBeenCalledWith({
      installationId: 99,
      owner: 'acme',
      repo: 'app',
      base: 'p'.repeat(40),
      head: 'h'.repeat(40),
    });
  });

  it('also drops findings whose pre-rename path is in the delta', async () => {
    const ctx = fullCtx([file('src/new.ts')], 'h'.repeat(40));
    const prior = priorReview('p'.repeat(40), [
      { filePath: 'src/old.ts', lineNumber: 5, message: 'on old name' },
      { filePath: 'src/unrelated.ts', lineNumber: 9, message: 'untouched' },
    ]);
    const prService = stubPrService([
      file('src/new.ts', { status: 'renamed', previousPath: 'src/old.ts' }),
    ]);
    const svc = new IncrementalReviewService(prService, stubConfig());

    const result = await svc.plan(ctx, 99, prior);

    expect(result.carriedForward.map((f) => f.message)).toEqual(['untouched']);
  });

  it('carries every prior finding forward on an empty delta (force-push no-op)', async () => {
    const ctx = fullCtx([file('src/a.ts')], 'h'.repeat(40));
    const prior = priorReview('p'.repeat(40), [
      { filePath: 'src/a.ts', lineNumber: 1, message: 'still applies' },
    ]);
    const prService = stubPrService([]);
    const svc = new IncrementalReviewService(prService, stubConfig());

    const result = await svc.plan(ctx, 99, prior);

    expect(result.useIncremental).toBe(true);
    expect(result.ctx.files).toEqual([]);
    expect(result.carriedForward).toHaveLength(1);
  });
});
