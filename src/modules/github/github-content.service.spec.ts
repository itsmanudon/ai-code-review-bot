import { Test } from '@nestjs/testing';
import { GithubAuthService } from './github-auth.service';
import { GithubContentService } from './github-content.service';

function makeOctokit(reply: () => Promise<{ data: unknown }>) {
  return { repos: { getContent: jest.fn(reply) } };
}

async function build(reply: () => Promise<{ data: unknown }>): Promise<GithubContentService> {
  const octokit = makeOctokit(reply);
  const moduleRef = await Test.createTestingModule({
    providers: [
      GithubContentService,
      {
        provide: GithubAuthService,
        useValue: { forInstallation: jest.fn().mockReturnValue(octokit) },
      },
    ],
  }).compile();
  return moduleRef.get(GithubContentService);
}

describe('GithubContentService', () => {
  it('decodes base64 file content', async () => {
    const svc = await build(async () => ({
      data: {
        type: 'file',
        encoding: 'base64',
        content: Buffer.from('export const x = 1;').toString('base64'),
      },
    }));
    const out = await svc.getFileContent({
      installationId: 1,
      owner: 'o',
      repo: 'r',
      path: 'x.ts',
    });
    expect(out).toBe('export const x = 1;');
  });

  it('returns null for directories', async () => {
    const svc = await build(async () => ({ data: [] }));
    expect(
      await svc.getFileContent({ installationId: 1, owner: 'o', repo: 'r', path: 'src' }),
    ).toBeNull();
  });

  it('returns null on 404 (file missing at ref)', async () => {
    const svc = await build(async () => {
      const err = Object.assign(new Error('not found'), { status: 404 });
      throw err;
    });
    expect(
      await svc.getFileContent({ installationId: 1, owner: 'o', repo: 'r', path: 'gone.ts' }),
    ).toBeNull();
  });

  it('propagates non-404 errors', async () => {
    const svc = await build(async () => {
      const err = Object.assign(new Error('rate limited'), { status: 403 });
      throw err;
    });
    await expect(
      svc.getFileContent({ installationId: 1, owner: 'o', repo: 'r', path: 'x.ts' }),
    ).rejects.toThrow(/rate limited/);
  });
});
