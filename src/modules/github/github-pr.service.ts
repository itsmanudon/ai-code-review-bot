import { Injectable, Logger } from '@nestjs/common';
import { GithubAuthService } from './github-auth.service';
import { ChangedFile, ChangedFileStatus, PullRequestContext } from './types';

// GitHub's hard cap on the /files endpoint is 3000 entries (per-PR).
const GITHUB_PR_FILES_HARD_CAP = 3000;
const PAGE_SIZE = 100;

export interface FetchPrInput {
  installationId: number;
  owner: string;
  repo: string;
  prNumber: number;
}

@Injectable()
export class GithubPrService {
  private readonly logger = new Logger(GithubPrService.name);

  constructor(private readonly auth: GithubAuthService) {}

  async fetchPr(input: FetchPrInput): Promise<PullRequestContext> {
    const octokit = this.auth.forInstallation(input.installationId);
    const { owner, repo, prNumber } = input;

    const { data: pr } = await octokit.pulls.get({ owner, repo, pull_number: prNumber });

    const files: ChangedFile[] = [];
    for await (const response of octokit.paginate.iterator(octokit.pulls.listFiles, {
      owner,
      repo,
      pull_number: prNumber,
      per_page: PAGE_SIZE,
    })) {
      for (const file of response.data) {
        files.push({
          path: file.filename,
          previousPath: file.previous_filename,
          status: file.status as ChangedFileStatus,
          additions: file.additions,
          deletions: file.deletions,
          patch: file.patch,
        });
        if (files.length >= GITHUB_PR_FILES_HARD_CAP) break;
      }
      if (files.length >= GITHUB_PR_FILES_HARD_CAP) break;
    }

    const totalFiles = pr.changed_files;
    const truncated = totalFiles > files.length;
    if (truncated) {
      this.logger.warn(
        `PR ${owner}/${repo}#${prNumber} has ${totalFiles} files; only ${files.length} retrievable via API`,
      );
    }

    return {
      owner,
      repo,
      prNumber,
      metadata: {
        title: pr.title,
        body: pr.body ?? '',
        author: pr.user?.login ?? 'unknown',
        draft: pr.draft ?? false,
        baseSha: pr.base.sha,
        headSha: pr.head.sha,
        baseRef: pr.base.ref,
        headRef: pr.head.ref,
      },
      files,
      totalFiles,
      truncated,
    };
  }
}
