import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Octokit } from '@octokit/rest';
import { createAppAuth } from '@octokit/auth-app';
import { decodeGithubPrivateKey } from '../../config/env.validation';

export type AuthenticatedOctokit = Octokit;

@Injectable()
export class GithubAuthService {
  private readonly appId: number;
  private readonly privateKey: string;
  private readonly cache = new Map<number, AuthenticatedOctokit>();

  constructor(config: ConfigService) {
    this.appId = config.getOrThrow<number>('GITHUB_APP_ID');
    this.privateKey = decodeGithubPrivateKey(config.getOrThrow<string>('GITHUB_APP_PRIVATE_KEY'));
  }

  /**
   * Returns an Octokit instance authenticated as the given installation.
   * The underlying `@octokit/auth-app` strategy caches installation tokens
   * and refreshes them ~1 minute before expiry, so we cache one Octokit
   * per installation for the lifetime of the process.
   */
  forInstallation(installationId: number): AuthenticatedOctokit {
    const cached = this.cache.get(installationId);
    if (cached) return cached;

    const client = new Octokit({
      authStrategy: createAppAuth,
      auth: {
        appId: this.appId,
        privateKey: this.privateKey,
        installationId,
      },
    });
    this.cache.set(installationId, client);
    return client;
  }
}
