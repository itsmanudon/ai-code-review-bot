import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { Job } from 'bullmq';
import { EventBus } from '../../events/event-bus.service';
import { PrReviewRequestedPayload, REVIEW_EVENTS } from '../../events/types';
import { MetricsService } from '../../observability/metrics.service';
import { GithubPrService } from '../github/github-pr.service';
import { GithubReviewService } from '../github/github-review.service';
import { ReviewEngineService } from '../review-engine/review-engine.service';
import { REVIEW_QUEUE_NAME } from './queue.constants';

const concurrency = Math.max(1, Number(process.env.BULL_CONCURRENCY ?? 5));

@Processor(REVIEW_QUEUE_NAME, { concurrency })
export class ReviewWorker extends WorkerHost {
  private readonly logger = new Logger(ReviewWorker.name);

  constructor(
    private readonly prService: GithubPrService,
    private readonly engine: ReviewEngineService,
    private readonly poster: GithubReviewService,
    private readonly bus: EventBus,
    private readonly metrics: MetricsService,
  ) {
    super();
  }

  async process(job: Job<PrReviewRequestedPayload>): Promise<void> {
    const p = job.data;
    const tag = `${p.owner}/${p.repo}#${p.prNumber}@${p.headSha.slice(0, 7)}`;
    const jobId = job.id ?? `${p.deliveryId}`;
    const startedAt = new Date().toISOString();
    const t0 = Date.now();

    this.bus.emit(REVIEW_EVENTS.Started, {
      ...this.coords(p),
      deliveryId: p.deliveryId,
      jobId,
      startedAt,
    });

    try {
      const ctx = await this.prService.fetchPr({
        installationId: p.installationId,
        owner: p.owner,
        repo: p.repo,
        prNumber: p.prNumber,
      });

      const review = await this.engine.review(ctx);
      const post = await this.poster.postReview(ctx, review, p.installationId);

      this.logger.log(
        `${tag} → ${review.overall_recommendation}: ${review.findings.length} finding(s), ` +
          `${post.inlineComments} inline, ${post.demotedFindings} demoted, ` +
          `$${review.costUsd.toFixed(4)} across ${review.chunks} chunk(s)` +
          (post.dismissedReviewIds.length > 0
            ? `, dismissed ${post.dismissedReviewIds.length} prior`
            : ''),
      );

      this.metrics.recordReview('completed', Date.now() - t0);
      this.metrics.recordClaudeCost(p.installationId, review.costUsd);

      this.bus.emit(REVIEW_EVENTS.Completed, {
        ...this.coords(p),
        deliveryId: p.deliveryId,
        jobId,
        finishedAt: new Date().toISOString(),
        costUsd: review.costUsd,
        findingsCount: review.findings.length,
        recommendation: review.overall_recommendation,
      });
    } catch (err) {
      this.metrics.recordReview('failed', Date.now() - t0);
      const reason = err instanceof Error ? err.message : String(err);
      this.bus.emit(REVIEW_EVENTS.Failed, {
        ...this.coords(p),
        deliveryId: p.deliveryId,
        jobId,
        failedAt: new Date().toISOString(),
        reason,
        attempts: job.attemptsMade + 1,
      });
      throw err;
    }
  }

  private coords(p: PrReviewRequestedPayload) {
    return {
      installationId: p.installationId,
      owner: p.owner,
      repo: p.repo,
      prNumber: p.prNumber,
      headSha: p.headSha,
      baseSha: p.baseSha,
    };
  }
}
