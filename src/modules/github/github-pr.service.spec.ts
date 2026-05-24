import { Test } from '@nestjs/testing';
import { GithubAuthService } from './github-auth.service';
import { GithubPrService } from './github-pr.service';

function buildOctokit(opts: {
  prFiles: Array<{
    filename: string;
    status: string;
    additions: number;
    deletions: number;
    patch?: string;
    previous_filename?: string;
  }>;
  changedFilesTotal?: number;
  prOverrides?: Record<string, unknown>;
  pageSize?: number;
}) {
  const pageSize = opts.pageSize ?? 100;
  const total = opts.changedFilesTotal ?? opts.prFiles.length;
  return {
    pulls: {
      get: jest.fn(async () => ({
        data: {
          title: 'test pr',
          body: 'desc',
          user: { login: 'octocat' },
          draft: false,
          changed_files: total,
          base: { sha: 'b'.repeat(40), ref: 'main' },
          head: { sha: 'h'.repeat(40), ref: 'feature' },
          ...opts.prOverrides,
        },
      })),
      listFiles: 'listFiles' as unknown,
    },
    paginate: {
      iterator: jest.fn(async function* () {
        for (let i = 0; i < opts.prFiles.length; i += pageSize) {
          yield { data: opts.prFiles.slice(i, i + pageSize) };
        }
      }),
    },
  };
}

describe('GithubPrService', () => {
  async function build(octokit: ReturnType<typeof buildOctokit>): Promise<GithubPrService> {
    const moduleRef = await Test.createTestingModule({
      providers: [
        GithubPrService,
        {
          provide: GithubAuthService,
          useValue: { forInstallation: jest.fn().mockReturnValue(octokit) },
        },
      ],
    }).compile();
    return moduleRef.get(GithubPrService);
  }

  it('normalizes a PR with a single file', async () => {
    const octokit = buildOctokit({
      prFiles: [
        {
          filename: 'src/foo.ts',
          status: 'modified',
          additions: 4,
          deletions: 1,
          patch: '@@ -1 +1,4 @@',
        },
      ],
    });
    const svc = await build(octokit);
    const ctx = await svc.fetchPr({ installationId: 1, owner: 'o', repo: 'r', prNumber: 7 });

    expect(ctx.files).toHaveLength(1);
    expect(ctx.files[0]).toMatchObject({
      path: 'src/foo.ts',
      status: 'modified',
      additions: 4,
      deletions: 1,
    });
    expect(ctx.truncated).toBe(false);
    expect(ctx.metadata.headSha).toBe('h'.repeat(40));
    expect(ctx.metadata.draft).toBe(false);
  });

  it('exhausts pagination across multiple pages', async () => {
    const files = Array.from({ length: 250 }, (_, i) => ({
      filename: `src/f${i}.ts`,
      status: 'added' as const,
      additions: 1,
      deletions: 0,
    }));
    const octokit = buildOctokit({ prFiles: files });
    const svc = await build(octokit);
    const ctx = await svc.fetchPr({ installationId: 1, owner: 'o', repo: 'r', prNumber: 7 });
    expect(ctx.files).toHaveLength(250);
    expect(ctx.totalFiles).toBe(250);
    expect(ctx.truncated).toBe(false);
  });

  it('flags truncation when PR exceeds the 3000-file cap', async () => {
    const files = Array.from({ length: 3000 }, (_, i) => ({
      filename: `src/f${i}.ts`,
      status: 'modified' as const,
      additions: 1,
      deletions: 1,
    }));
    const octokit = buildOctokit({ prFiles: files, changedFilesTotal: 4500 });
    const svc = await build(octokit);
    const ctx = await svc.fetchPr({ installationId: 1, owner: 'o', repo: 'r', prNumber: 7 });
    expect(ctx.files).toHaveLength(3000);
    expect(ctx.totalFiles).toBe(4500);
    expect(ctx.truncated).toBe(true);
  });

  it('preserves rename metadata', async () => {
    const octokit = buildOctokit({
      prFiles: [
        {
          filename: 'src/new.ts',
          previous_filename: 'src/old.ts',
          status: 'renamed',
          additions: 0,
          deletions: 0,
        },
      ],
    });
    const svc = await build(octokit);
    const ctx = await svc.fetchPr({ installationId: 1, owner: 'o', repo: 'r', prNumber: 7 });
    expect(ctx.files[0].previousPath).toBe('src/old.ts');
    expect(ctx.files[0].status).toBe('renamed');
  });
});
