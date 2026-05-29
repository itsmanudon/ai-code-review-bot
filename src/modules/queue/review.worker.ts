import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { Job } from 'bullmq';
import { EventBus } from '../../events/event-bus.service';
import { PrReviewRequestedPayload, REVIEW_EVENTS } from '../../events/types';
import { MetricsService } from '../../observability/metrics.service';
import { GithubPrService } from '../github/github-pr.service';
import { GithubReviewService } from '../github/github-review.service';
import { GuardrailsService } from '../guardrails/guardrails.service';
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
    private readonly guardrails: GuardrailsService,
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
      // Cheap pre-check: installation budget remaining? Skip before we even fetch the PR.
      const allowed = await this.guardrails.checkInstallation(p.installationId);
      if (!allowed.ok) {
        await this.skipReview(p, tag, jobId, allowed.reason);
        return;
      }

      const ctx = await this.prService.fetchPr({
        installationId: p.installationId,
        owner: p.owner,
        repo: p.repo,
        prNumber: p.prNumber,
      });

      // Pre-flight: would this single review blow the per-review ceiling?
      const estimate = this.engine.estimateCost(ctx);
      const preflight = this.guardrails.checkPreflight(estimate.estimatedUsd);
      if (!preflight.ok) {
        await this.poster.postNotice(ctx, p.installationId, preflight.reason);
        this.logger.log(`${tag} skipped pre-flight ($${estimate.estimatedUsd.toFixed(4)} est)`);
        this.emitCompleted(p, jobId, 0, 0, 'comment');
        return;
      }

      const review = await this.engine.review(ctx, p.installationId);
      await this.guardrails.record(p.installationId, review.costUsd);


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

      this.emitCompleted(
        p,
        jobId,
        review.costUsd,
        review.findings.length,
        review.overall_recommendation,
      );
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

  private async skipReview(
    p: PrReviewRequestedPayload,
    tag: string,
    jobId: string,
    reason: string,
  ): Promise<void> {
    // Best-effort notice; even if the comment fails, we still mark the job complete.
    try {
      const ctx = await this.prService.fetchPr({
        installationId: p.installationId,
        owner: p.owner,
        repo: p.repo,
        prNumber: p.prNumber,
      });
      await this.poster.postNotice(ctx, p.installationId, reason);
    } catch (err) {
      this.logger.warn(
        `${tag}: failed to post skip notice: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    this.logger.log(`${tag} skipped: ${reason}`);
    this.emitCompleted(p, jobId, 0, 0, 'comment');
  }

  private emitCompleted(
    p: PrReviewRequestedPayload,
    jobId: string,
    costUsd: number,
    findingsCount: number,
    recommendation: 'approve' | 'comment' | 'request_changes',
  ): void {
    this.bus.emit(REVIEW_EVENTS.Completed, {
      ...this.coords(p),
      deliveryId: p.deliveryId,
      jobId,
      finishedAt: new Date().toISOString(),
      costUsd,
      findingsCount,
      recommendation,
    });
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
