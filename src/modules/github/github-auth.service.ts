import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Octokit } from '@octokit/rest';
import { retry } from '@octokit/plugin-retry';
import { createAppAuth } from '@octokit/auth-app';
import { decodeGithubPrivateKey } from '../../config/env.validation';

// Octokit with retry plugin — respects Retry-After and x-ratelimit headers,
// exponential backoff for 5xx, and skips retries on 4xx (except 408/429).
const OctokitWithRetry = Octokit.plugin(retry);

export type AuthenticatedOctokit = InstanceType<typeof OctokitWithRetry>;

@Injectable()
export class GithubAuthService {
  private readonly logger = new Logger(GithubAuthService.name);
  private readonly appId: number;
  private readonly privateKey: string;
  private readonly retries: number;
  private readonly cache = new Map<number, AuthenticatedOctokit>();

  constructor(config: ConfigService) {
    this.appId = config.getOrThrow<number>('GITHUB_APP_ID');
    this.privateKey = decodeGithubPrivateKey(config.getOrThrow<string>('GITHUB_APP_PRIVATE_KEY'));
    this.retries = config.get<number>('GITHUB_API_RETRIES', 3);
  }

  forInstallation(installationId: number): AuthenticatedOctokit {
    const cached = this.cache.get(installationId);
    if (cached) return cached;

    const client = new OctokitWithRetry({
      authStrategy: createAppAuth,
      auth: {
        appId: this.appId,
        privateKey: this.privateKey,
        installationId,
      },
      retry: { enabled: true, retries: this.retries },
      log: {
        debug: () => {},
        info: () => {},
        warn: (msg: string) => this.logger.warn(`octokit: ${msg}`),
        error: (msg: string) => this.logger.error(`octokit: ${msg}`),
      },
    });
    this.cache.set(installationId, client);
    return client;
  }
}
