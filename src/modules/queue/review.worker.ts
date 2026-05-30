import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { Job } from 'bullmq';
import { EventBus } from '../../events/event-bus.service';
import { PrReviewRequestedPayload, REVIEW_EVENTS } from '../../events/types';
import { InstallationRepository } from '../../persistence/installation.repository';
import { ReviewRepository } from '../../persistence/review.repository';
import { GithubPrService } from '../github/github-pr.service';
import { GithubReviewService } from '../github/github-review.service';
import { IncrementalReviewService } from '../review-engine/incremental.service';
import { ReviewEngineService } from '../review-engine/review-engine.service';
import { Finding } from '../review-engine/types';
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
    private readonly reviews: ReviewRepository,
    private readonly installations: InstallationRepository,
    private readonly incremental: IncrementalReviewService,
  ) {
    super();
  }

  async process(job: Job<PrReviewRequestedPayload>): Promise<void> {
    const p = job.data;
    const tag = `${p.owner}/${p.repo}#${p.prNumber}@${p.headSha.slice(0, 7)}`;
    const jobId = job.id ?? `${p.deliveryId}`;
    const startedAt = new Date().toISOString();
    const installationId = BigInt(p.installationId);

    const coords = {
      installationId,
      owner: p.owner,
      repo: p.repo,
      prNumber: p.prNumber,
      headSha: p.headSha,
    };

    // Server-side idempotency: if we've already completed a review for this exact
    // (installation, repo, PR, head_sha), short-circuit. Belt-and-suspenders with
    // BullMQ's jobId-based dedup and the Redis delivery-id dedup; covers cases
    // where Redis gets flushed or the BullMQ job is force-re-created.
    //
    // The `/review` slash command bypass is wired by the slash-command PR (#22),
    // which sets a jobIdSuffix on the payload; this check will become
    // `if (!p.jobIdSuffix)` once that lands.
    const existing = await this.reviews.findExistingCompleted(coords);
    if (existing) {
      this.logger.log(
        `${tag} short-circuited — existing completed review ${existing.id} (cost $${existing.costUsd})`,
      );
      return;
    }

    await this.installations.ensure(installationId, p.owner);

    this.bus.emit(REVIEW_EVENTS.Started, {
      ...this.coords(p),
      deliveryId: p.deliveryId,
      jobId,
      startedAt,
    });

    // We don't know the model/personas/promptVersion until the engine runs, but we
    // also want a `pending` row before the (potentially long) Claude calls so a
    // crash mid-review leaves a trace. Stamp placeholders and update at completion.
    const reviewRow = await this.reviews.createPending({
      ...coords,
      promptVersion: 'pending',
      model: 'pending',
      personas: [],
    });
    await this.reviews.markRunning(reviewRow.id);

    try {
      const fullCtx = await this.prService.fetchPr({
        installationId: p.installationId,
        owner: p.owner,
        repo: p.repo,
        prNumber: p.prNumber,
      });

      // #23 — for synchronize events, look up the prior completed review and
      // narrow the context to the delta. New / reopened / ready_for_review
      // events always do a full review.
      const prior =
        p.action === 'synchronize'
          ? await this.reviews.findMostRecentForPr(installationId, p.owner, p.repo, p.prNumber)
          : null;
      const plan = await this.incremental.plan(fullCtx, p.installationId, prior);

      const review = await this.engine.review(plan.ctx);
      // Carried-forward findings get merged into the artifact so the posted
      // review reflects everything the bot still believes about this PR.
      review.findings = [...review.findings, ...plan.carriedForward];

      const post = await this.poster.postReview(plan.ctx, review, p.installationId);

      await this.reviews.markCompleted({
        reviewId: reviewRow.id,
        outcome: review.overall_recommendation,
        costUsd: review.costUsd,
        // Token totals aren't surfaced on ReviewArtifact yet; the per-chunk
        // metrics in #13 cover this for monitoring. Persist zeros for now;
        // a small follow-up can roll them up onto the artifact.
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        githubReviewId: BigInt(post.reviewId),
        findings: review.findings.map((f) => this.findingToInput(f)),
      });

      this.logger.log(
        `${tag} → ${review.overall_recommendation}: ${review.findings.length} finding(s), ` +
          `${post.inlineComments} inline, ${post.demotedFindings} demoted, ` +
          `$${review.costUsd.toFixed(4)} across ${review.chunks} chunk(s)` +
          (plan.useIncremental ? `, incremental (${plan.reason})` : '') +
          (post.dismissedReviewIds.length > 0
            ? `, dismissed ${post.dismissedReviewIds.length} prior`
            : ''),
      );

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
      const reason = err instanceof Error ? err.message : String(err);
      await this.reviews.markFailed(reviewRow.id, reason);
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

  private findingToInput(f: Finding) {
    return {
      filePath: f.file,
      lineNumber: f.line,
      severity: f.severity,
      category: f.category,
      // persona will be populated once the multi-persona PR (#19) merges; the
      // DB column accepts NULL until then.
      message: f.message,
      suggestion: f.suggestion,
    };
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
