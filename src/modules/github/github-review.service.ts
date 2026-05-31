import { Injectable, Logger } from '@nestjs/common';
import { ReviewArtifact, Finding, Recommendation } from '../review-engine/types';
import { GithubAuthService } from './github-auth.service';
import { isLineInPatch } from './hunk-parser';
import { PullRequestContext } from './types';

/** Hidden HTML marker we tag every bot review with — used to find prior reviews on the same PR. */
export const BOT_REVIEW_MARKER = '<!-- ai-code-review-bot:v1 -->';

const SEVERITY_ICON: Record<Finding['severity'], string> = {
  blocker: '🚫',
  concern: '⚠️',
  nit: '💡',
};

const RECOMMENDATION_EVENT: Record<Recommendation, 'COMMENT' | 'APPROVE' | 'REQUEST_CHANGES'> = {
  approve: 'APPROVE',
  comment: 'COMMENT',
  request_changes: 'REQUEST_CHANGES',
};

export interface PostReviewResult {
  reviewId: number;
  inlineComments: number;
  demotedFindings: number;
  dismissedReviewIds: number[];
}

export interface PostNoticeResult {
  commentId: number;
}

@Injectable()
export class GithubReviewService {
  private readonly logger = new Logger(GithubReviewService.name);

  constructor(private readonly auth: GithubAuthService) {}

  async postReview(
    ctx: PullRequestContext,
    review: ReviewArtifact,
    installationId: number,
  ): Promise<PostReviewResult> {
    const octokit = this.auth.forInstallation(installationId);
    const { owner, repo, prNumber } = ctx;

    const patchesByPath = new Map(ctx.files.map((f) => [f.path, f.patch]));
    const { inline, demoted } = this.partitionFindings(review.findings, patchesByPath);

    const body = this.renderReviewBody(review, demoted);
    const event = RECOMMENDATION_EVENT[review.overall_recommendation];

    // Dismiss any prior bot reviews on this PR head so the UI doesn't accumulate stale runs.
    const dismissedReviewIds = await this.dismissPriorBotReviews(
      octokit,
      owner,
      repo,
      prNumber,
      ctx.metadata.headSha,
    );

    const comments = inline.map((f) => ({
      path: f.file,
      line: f.line,
      side: 'RIGHT' as const,
      body: this.renderFindingBody(f),
    }));

    const { data } = await octokit.pulls.createReview({
      owner,
      repo,
      pull_number: prNumber,
      commit_id: ctx.metadata.headSha,
      body,
      event,
      comments,
    });

    this.logger.log(
      `Posted review ${data.id} on ${owner}/${repo}#${prNumber}: ` +
        `${event}, ${inline.length} inline, ${demoted.length} demoted, dismissed ${dismissedReviewIds.length} prior`,
    );

    return {
      reviewId: data.id,
      inlineComments: inline.length,
      demotedFindings: demoted.length,
      dismissedReviewIds,
    };
  }

  /**
   * Posts a plain PR comment (not a review) when the bot is intentionally skipping
   * — e.g. budget exhausted, PR too large for the per-review ceiling. Authors see
   * a clear reason rather than silent inaction.
   */
  async postNotice(
    ctx: PullRequestContext,
    installationId: number,
    reason: string,
  ): Promise<PostNoticeResult> {
    const octokit = this.auth.forInstallation(installationId);
    const body = [
      BOT_REVIEW_MARKER,
      `**Review skipped.** ${reason}`,
      '',
      '---',
      `<sub>ai-code-review-bot — no charge incurred for this PR.</sub>`,
    ].join('\n');

    const { data } = await octokit.issues.createComment({
      owner: ctx.owner,
      repo: ctx.repo,
      issue_number: ctx.prNumber,
      body,
    });
    return { commentId: data.id };
  }

  private partitionFindings(
    findings: Finding[],
    patchesByPath: Map<string, string | undefined>,
  ): { inline: Finding[]; demoted: Finding[] } {
    const inline: Finding[] = [];
    const demoted: Finding[] = [];
    for (const f of findings) {
      const patch = patchesByPath.get(f.file);
      if (patch && isLineInPatch(patch, f.line)) {
        inline.push(f);
      } else {
        demoted.push(f);
      }
    }
    return { inline, demoted };
  }

  private renderReviewBody(review: ReviewArtifact, demoted: Finding[]): string {
    const lines: string[] = [];
    lines.push(BOT_REVIEW_MARKER);
    lines.push(review.summary || '_No summary provided._');

    if (demoted.length > 0) {
      lines.push('', '### Findings not tied to a diff hunk');
      for (const f of demoted) {
        lines.push(`- ${SEVERITY_ICON[f.severity]} **${f.file}** — ${f.message}`);
      }
    }

    if (review.skippedFiles.length > 0) {
      lines.push(
        '',
        `_Skipped ${review.skippedFiles.length} file(s) from review (generated, binary, or filtered)._`,
      );
    }

    lines.push(
      '',
      '---',
      `<sub>Reviewed by **ai-code-review-bot** (${review.model}, prompt ${review.promptVersion}, $${review.costUsd.toFixed(4)}, ${review.chunks} chunk${review.chunks === 1 ? '' : 's'}).</sub>`,
    );

    return lines.join('\n');
  }

  private renderFindingBody(f: Finding): string {
    const lines = [
      `${SEVERITY_ICON[f.severity]} **${f.severity}** · _${f.category}_`,
      '',
      f.message,
    ];
    if (f.suggestion) {
      lines.push('', '```suggestion', f.suggestion, '```');
    }
    return lines.join('\n');
  }

  private async dismissPriorBotReviews(
    octokit: ReturnType<GithubAuthService['forInstallation']>,
    owner: string,
    repo: string,
    prNumber: number,
    headSha: string,
  ): Promise<number[]> {
    const dismissed: number[] = [];
    try {
      const reviews = await octokit.paginate(octokit.pulls.listReviews, {
        owner,
        repo,
        pull_number: prNumber,
        per_page: 100,
      });
      const ours = reviews.filter(
        (r) =>
          r.body?.includes(BOT_REVIEW_MARKER) &&
          r.commit_id === headSha &&
          r.state !== 'DISMISSED' &&
          // Only REQUEST_CHANGES / APPROVED reviews can be dismissed; COMMENT reviews can't.
          (r.state === 'CHANGES_REQUESTED' || r.state === 'APPROVED'),
      );
      for (const r of ours) {
        try {
          await octokit.pulls.dismissReview({
            owner,
            repo,
            pull_number: prNumber,
            review_id: r.id,
            message: 'Superseded by a fresh review on the same commit.',
          });
          dismissed.push(r.id);
        } catch (err) {
          // Non-fatal — we'd rather post the new review than fail because we couldn't tidy up.
          this.logger.warn(
            `Failed to dismiss prior bot review ${r.id} on ${owner}/${repo}#${prNumber}: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }
    } catch (err) {
      this.logger.warn(
        `Failed to list prior reviews on ${owner}/${repo}#${prNumber}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    return dismissed;
  }
}
