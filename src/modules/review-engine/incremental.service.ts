import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  Finding as PrismaFinding,
  FindingCategory as PrismaFindingCategory,
  FindingSeverity as PrismaFindingSeverity,
  Review,
} from '@prisma/client';
import { GithubPrService } from '../github/github-pr.service';
import { PullRequestContext } from '../github/types';
import { Finding } from './types';

export interface IncrementalDecision {
  /** True when the worker should run the engine on `ctx` AND merge `carriedForward` into the result. */
  useIncremental: boolean;
  /**
   * PR context where `files` is narrowed to the delta since the prior review.
   * Same shape as a normal `fetchPr` result so the engine doesn't need to know.
   */
  ctx: PullRequestContext;
  /** Findings to carry forward unchanged from the prior review. Empty when not incremental. */
  carriedForward: Finding[];
  /** Brief log-friendly summary of the decision (file counts, savings). */
  reason: string;
}

@Injectable()
export class IncrementalReviewService {
  private readonly logger = new Logger(IncrementalReviewService.name);
  private readonly enabled: boolean;

  constructor(
    private readonly prService: GithubPrService,
    config: ConfigService,
  ) {
    this.enabled = config.get<string>('INCREMENTAL_REVIEW_ENABLED', 'true') !== 'false';
  }

  /**
   * Tries to narrow a full PR review down to just the changes since the prior
   * review. Returns `useIncremental: false` and a regular full context when:
   *   - the feature is disabled via env
   *   - this is the first review for the PR (no prior)
   *   - the prior review's head SHA is the same (no new commits)
   *   - the compare API returns no delta files (edge case)
   *
   * On the happy path: returns a context with only the delta files plus
   * the prior review's findings that touched non-delta files (carried
   * forward verbatim). The bot's existing review of those files stays
   * relevant; only the new code needs fresh review.
   */
  async plan(
    fullCtx: PullRequestContext,
    installationId: number,
    priorReview: (Review & { findings: PrismaFinding[] }) | null,
  ): Promise<IncrementalDecision> {
    if (!this.enabled || !priorReview) {
      return this.fullFallback(fullCtx, priorReview ? 'feature disabled' : 'no prior review');
    }

    if (priorReview.headSha === fullCtx.metadata.headSha) {
      return this.fullFallback(fullCtx, 'head SHA unchanged from prior review');
    }

    const delta = await this.prService.compareCommits({
      installationId,
      owner: fullCtx.owner,
      repo: fullCtx.repo,
      base: priorReview.headSha,
      head: fullCtx.metadata.headSha,
    });

    if (delta.files.length === 0) {
      // No actual code changed (e.g. a force-push that's identical, or a
      // rebase). Carry every prior finding forward and skip the Claude call.
      return {
        useIncremental: true,
        ctx: { ...fullCtx, files: [], totalFiles: 0, truncated: false },
        carriedForward: priorReview.findings.map(this.toEngineFinding),
        reason: 'empty delta — carrying every prior finding forward',
      };
    }

    const deltaPaths = new Set(delta.files.map((f) => f.path));
    // A renamed file shows up in the delta with both old + new paths in some
    // cases; treat the old path as also "in the delta" so stale findings
    // pointing at the pre-rename path get dropped (the new review will
    // re-surface them on the new path if applicable).
    for (const f of delta.files) {
      if (f.previousPath) deltaPaths.add(f.previousPath);
    }

    const carriedForward = priorReview.findings
      .filter((f) => !deltaPaths.has(f.filePath))
      .map(this.toEngineFinding);

    this.logger.log(
      `${fullCtx.owner}/${fullCtx.repo}#${fullCtx.prNumber} incremental: ` +
        `${delta.files.length}/${fullCtx.files.length} files in delta, ` +
        `${carriedForward.length}/${priorReview.findings.length} findings carried forward`,
    );

    return {
      useIncremental: true,
      ctx: {
        ...fullCtx,
        files: delta.files,
        totalFiles: delta.files.length,
        truncated: delta.truncated,
      },
      carriedForward,
      reason: `${delta.files.length}/${fullCtx.files.length} files in delta`,
    };
  }

  private fullFallback(ctx: PullRequestContext, reason: string): IncrementalDecision {
    return {
      useIncremental: false,
      ctx,
      carriedForward: [],
      reason,
    };
  }

  private toEngineFinding = (f: PrismaFinding): Finding => ({
    file: f.filePath,
    line: f.lineNumber,
    severity: f.severity as PrismaFindingSeverity as Finding['severity'],
    category: f.category as PrismaFindingCategory as Finding['category'],
    // persona field surfaces here once the multi-persona PR (#19) merges;
    // not on this branch's Finding type.
    message: f.message,
    suggestion: f.suggestion ?? undefined,
  });
}
