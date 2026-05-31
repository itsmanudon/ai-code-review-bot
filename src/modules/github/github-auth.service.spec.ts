import { Test } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { GithubAuthService } from './github-auth.service';
import { RateLimitTracker } from './rate-limit.tracker';

const VALID_PEM = '-----BEGIN PRIVATE KEY-----\nTEST\n-----END PRIVATE KEY-----';

describe('GithubAuthService', () => {
  async function build(privateKey: string): Promise<GithubAuthService> {
    const moduleRef = await Test.createTestingModule({
      providers: [
        GithubAuthService,
        RateLimitTracker,
        {
          provide: ConfigService,
          useValue: {
            getOrThrow: jest.fn((key: string) => {
              if (key === 'GITHUB_APP_ID') return 12345;
              if (key === 'GITHUB_APP_PRIVATE_KEY') return privateKey;
              throw new Error(`unexpected config key ${key}`);
            }),
            get: jest.fn((key: string, def: unknown) => {
              if (key === 'GITHUB_API_RETRIES') return 3;
              return def;
            }),
          },
        },
      ],
    }).compile();
    return moduleRef.get(GithubAuthService);
  }

  it('caches the Octokit instance per installation id', async () => {
    const service = await build(VALID_PEM);
    const a = service.forInstallation(42);
    const b = service.forInstallation(42);
    const c = service.forInstallation(43);
    expect(a).toBe(b);
    expect(a).not.toBe(c);
  });

  it('rejects a malformed private key at boot', async () => {
    await expect(build('not-a-pem')).rejects.toThrow(/not a valid PEM/);
  });

  it('accepts a PEM with escaped newlines', async () => {
    const escaped = '-----BEGIN PRIVATE KEY-----\\nTEST\\n-----END PRIVATE KEY-----';
    const service = await build(escaped);
    expect(service.forInstallation(1)).toBeDefined();
  });

  it('accepts a base64-encoded PEM', async () => {
    const b64 = Buffer.from(VALID_PEM, 'utf8').toString('base64');
    const service = await build(b64);
    expect(service.forInstallation(1)).toBeDefined();
  });
});
