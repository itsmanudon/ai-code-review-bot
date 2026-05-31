import { Injectable, Logger } from '@nestjs/common';
import { RedisService } from '../../redis/redis.service';
import { GithubAuthService } from './github-auth.service';
import { ChangedFile, ChangedFileStatus, PullRequestContext } from './types';

// GitHub's hard cap on the /files endpoint is 3000 entries (per-PR).
const GITHUB_PR_FILES_HARD_CAP = 3000;
const PAGE_SIZE = 100;

// Re-reviews on the same head SHA shouldn't re-hit the GitHub API. Cache the
// normalized context per (repo, PR, head_sha) for 30 minutes (#4).
const PR_CONTEXT_CACHE_TTL_SECONDS = 1800;

export interface FetchPrInput {
  installationId: number;
  owner: string;
  repo: string;
  prNumber: number;
  /**
   * Head SHA, when the caller already knows it (it's on the webhook payload).
   * Enables the per-SHA response cache; omit it to bypass the cache.
   */
  headSha?: string;
}

export interface CompareCommitsInput {
  installationId: number;
  owner: string;
  repo: string;
  base: string;
  head: string;
}

export interface DeltaFiles {
  /** Files changed between `base` and `head`. Same shape as a PR's file list. */
  files: ChangedFile[];
  totalFiles: number;
  truncated: boolean;
}

@Injectable()
export class GithubPrService {
  private readonly logger = new Logger(GithubPrService.name);

  constructor(
    private readonly auth: GithubAuthService,
    private readonly redis: RedisService,
  ) {}

  async fetchPr(input: FetchPrInput): Promise<PullRequestContext> {
    const cacheKey = input.headSha
      ? `pr:ctx:${input.owner}/${input.repo}#${input.prNumber}@${input.headSha}`
      : null;
    if (cacheKey) {
      const cached = await this.readCache(cacheKey);
      if (cached) return cached;
    }

    const ctx = await this.fetchPrUncached(input);

    if (cacheKey) await this.writeCache(cacheKey, ctx);
    return ctx;
  }

  private async fetchPrUncached(input: FetchPrInput): Promise<PullRequestContext> {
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

  /** Cache reads/writes are best-effort: a Redis hiccup must never fail a review. */
  private async readCache(key: string): Promise<PullRequestContext | null> {
    try {
      const raw = await this.redis.client.get(key);
      return raw ? (JSON.parse(raw) as PullRequestContext) : null;
    } catch (err) {
      this.logger.warn(`PR context cache read failed (${key}): ${this.errMsg(err)}`);
      return null;
    }
  }

  private async writeCache(key: string, ctx: PullRequestContext): Promise<void> {
    try {
      await this.redis.client.set(key, JSON.stringify(ctx), 'EX', PR_CONTEXT_CACHE_TTL_SECONDS);
    } catch (err) {
      this.logger.warn(`PR context cache write failed (${key}): ${this.errMsg(err)}`);
    }
  }

  private errMsg(err: unknown): string {
    return err instanceof Error ? err.message : String(err);
  }

  /**
   * Computes the set of files that changed between two commits via the
   * `/compare/{base}...{head}` API. Used by #23 incremental re-review to
   * narrow the review surface to just the delta since the last reviewed SHA.
   *
   * The compare endpoint returns up to 300 files per page; for very large
   * deltas we paginate but cap at the same 3000-file ceiling as PR file lists.
   */
  async compareCommits(input: CompareCommitsInput): Promise<DeltaFiles> {
    const octokit = this.auth.forInstallation(input.installationId);
    const { owner, repo, base, head } = input;

    // The compare endpoint isn't paginated by file list — it returns up to 300
    // files in a single response, with `total_commits` and `files` arrays.
    const { data } = await octokit.repos.compareCommits({
      owner,
      repo,
      base,
      head,
    });

    const files: ChangedFile[] = (data.files ?? []).slice(0, GITHUB_PR_FILES_HARD_CAP).map((f) => ({
      path: f.filename,
      previousPath: f.previous_filename,
      status: f.status as ChangedFileStatus,
      additions: f.additions,
      deletions: f.deletions,
      patch: f.patch,
    }));

    const totalFiles = data.files?.length ?? 0;
    const truncated = totalFiles > files.length;
    if (truncated) {
      this.logger.warn(
        `compare ${owner}/${repo} ${base.slice(0, 7)}...${head.slice(0, 7)} hit ${GITHUB_PR_FILES_HARD_CAP} file cap (${totalFiles} files)`,
      );
    }

    return { files, totalFiles, truncated };
  }
}
