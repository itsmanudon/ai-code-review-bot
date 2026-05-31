import { Injectable } from '@nestjs/common';
import {
  FeedbackReaction,
  Finding as PrismaFinding,
  FindingFeedback,
  PersonaId as PrismaPersonaId,
  Prisma,
  Review,
  ReviewOutcome,
  ReviewStatus,
} from '@prisma/client';
import { PrismaService } from './prisma.service';

export interface ReviewCoordinates {
  installationId: bigint;
  owner: string;
  repo: string;
  prNumber: number;
  headSha: string;
}

export interface CreateReviewInput extends ReviewCoordinates {
  promptVersion: string;
  model: string;
  personas: string[];
}

export interface FindingInput {
  filePath: string;
  lineNumber: number;
  severity: 'blocker' | 'concern' | 'nit';
  category: 'bug' | 'security' | 'perf' | 'maintainability' | 'tests' | 'docs';
  persona?: 'generalist' | 'security' | 'performance' | 'maintainability';
  message: string;
  suggestion?: string;
  githubCommentId?: bigint;
}

export interface CompleteReviewInput {
  reviewId: string;
  outcome: ReviewOutcome;
  costUsd: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  githubReviewId?: bigint;
  findings: FindingInput[];
}

export interface SpendByDay {
  day: Date;
  totalUsd: number;
  reviewCount: number;
}

@Injectable()
export class ReviewRepository {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Server-side idempotency: returns an existing completed review for the same
   * (installation, repo, PR, head_sha) if one exists. The worker uses this
   * before doing any expensive work — covers the case where a redelivered
   * webhook slips past Redis-based dedup (e.g. after a Redis flush).
   */
  async findExistingCompleted(coords: ReviewCoordinates): Promise<Review | null> {
    return this.prisma.review.findFirst({
      where: {
        installationId: coords.installationId,
        owner: coords.owner,
        repo: coords.repo,
        prNumber: coords.prNumber,
        headSha: coords.headSha,
        status: ReviewStatus.completed,
      },
    });
  }

  /**
   * Creates a `pending` row at job pickup. If a row already exists for these
   * coordinates we re-use it — handles BullMQ retries, re-deliveries, and the
   * `/review` slash command's force-re-run case (which uses a distinct jobId
   * but lands on the same coordinates).
   */
  async createPending(input: CreateReviewInput): Promise<Review> {
    return this.prisma.review.upsert({
      where: {
        installationId_owner_repo_prNumber_headSha: {
          installationId: input.installationId,
          owner: input.owner,
          repo: input.repo,
          prNumber: input.prNumber,
          headSha: input.headSha,
        },
      },
      create: {
        installationId: input.installationId,
        owner: input.owner,
        repo: input.repo,
        prNumber: input.prNumber,
        headSha: input.headSha,
        promptVersion: input.promptVersion,
        model: input.model,
        personas: input.personas as unknown as Prisma.InputJsonValue,
        status: ReviewStatus.pending,
      },
      // Re-pickup: bump back to pending and clear prior failure reasons.
      update: {
        promptVersion: input.promptVersion,
        model: input.model,
        personas: input.personas as unknown as Prisma.InputJsonValue,
        status: ReviewStatus.pending,
        failureReason: null,
        skipReason: null,
      },
    });
  }

  async markRunning(reviewId: string): Promise<void> {
    await this.prisma.review.update({
      where: { id: reviewId },
      data: { status: ReviewStatus.running, startedAt: new Date() },
    });
  }

  /**
   * Writes the completed review + all findings in one transaction so we never
   * end up with status=completed but no findings (or vice versa).
   */
  async markCompleted(input: CompleteReviewInput): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await tx.finding.deleteMany({ where: { reviewId: input.reviewId } });
      await tx.review.update({
        where: { id: input.reviewId },
        data: {
          status: ReviewStatus.completed,
          finishedAt: new Date(),
          outcome: input.outcome,
          costUsd: new Prisma.Decimal(input.costUsd),
          inputTokens: input.inputTokens,
          outputTokens: input.outputTokens,
          cacheReadTokens: input.cacheReadTokens,
          cacheWriteTokens: input.cacheWriteTokens,
          githubReviewId: input.githubReviewId,
          failureReason: null,
        },
      });
      if (input.findings.length > 0) {
        await tx.finding.createMany({
          data: input.findings.map((f) => ({
            reviewId: input.reviewId,
            filePath: f.filePath,
            lineNumber: f.lineNumber,
            severity: f.severity,
            category: f.category,
            persona: f.persona as PrismaPersonaId | undefined,
            message: f.message,
            suggestion: f.suggestion,
            githubCommentId: f.githubCommentId,
          })),
        });
      }
    });
  }

  async markFailed(reviewId: string, reason: string): Promise<void> {
    await this.prisma.review.update({
      where: { id: reviewId },
      data: {
        status: ReviewStatus.failed,
        finishedAt: new Date(),
        failureReason: reason,
      },
    });
  }

  async markSkipped(reviewId: string, reason: string): Promise<void> {
    await this.prisma.review.update({
      where: { id: reviewId },
      data: {
        status: ReviewStatus.skipped,
        finishedAt: new Date(),
        skipReason: reason,
      },
    });
  }

  /** Findings join used by #21 (feedback loop) and slash commands like /explain. */
  async findByCoordinates(
    coords: ReviewCoordinates,
  ): Promise<(Review & { findings: PrismaFinding[] }) | null> {
    return this.prisma.review.findFirst({
      where: {
        installationId: coords.installationId,
        owner: coords.owner,
        repo: coords.repo,
        prNumber: coords.prNumber,
        headSha: coords.headSha,
      },
      include: { findings: true },
      orderBy: { createdAt: 'desc' },
    });
  }

  /**
   * Records author feedback against a finding, identified by the GitHub
   * inline-comment id we stamped on the finding when the review was posted.
   * No-op (returns null) when we can't map the comment back to a known finding
   * (e.g. user replied to a non-bot review comment).
   *
   * Uses upsert because the same thread can fire multiple feedback events;
   * we let the latest reaction win rather than accumulate rows.
   */
  async recordFeedbackByCommentId(
    commentId: bigint,
    reaction: FeedbackReaction,
    dismissedBy?: string,
    dismissedReason?: string,
  ): Promise<FindingFeedback | null> {
    const finding = await this.prisma.finding.findFirst({
      where: { githubCommentId: commentId },
    });
    if (!finding) return null;

    return this.prisma.findingFeedback.upsert({
      where: { findingId: finding.id },
      create: {
        findingId: finding.id,
        reaction,
        dismissedBy,
        dismissedReason,
      },
      update: {
        reaction,
        dismissedBy: dismissedBy ?? undefined,
        dismissedReason: dismissedReason ?? undefined,
      },
    });
  }

  /**
   * Returns the most recent COMPLETED review for a PR across all head SHAs.
   * Used by #23 incremental re-review to find the prior review whose findings
   * we can carry forward / whose head SHA we'll diff against.
   */
  async findMostRecentForPr(
    installationId: bigint,
    owner: string,
    repo: string,
    prNumber: number,
  ): Promise<(Review & { findings: PrismaFinding[] }) | null> {
    return this.prisma.review.findFirst({
      where: {
        installationId,
        owner,
        repo,
        prNumber,
        status: ReviewStatus.completed,
      },
      include: { findings: true },
      orderBy: { createdAt: 'desc' },
    });
  }

  /**
   * Cost-by-installation-by-day rollup for the admin dashboard / observability.
   * Uses a raw query because Prisma's groupBy doesn't truncate dates to day boundaries.
   * Acceptance criteria from #14: returns in < 50ms over a year of synthetic data
   * (verified by the (installationId, createdAt) index).
   */
  async spendByDay(installationId: bigint, days = 30): Promise<SpendByDay[]> {
    const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
    const rows = await this.prisma.$queryRaw<
      Array<{ day: Date; total_usd: string; review_count: bigint }>
    >`
      SELECT
        date_trunc('day', "createdAt") AS day,
        SUM("costUsd")::TEXT AS total_usd,
        COUNT(*) AS review_count
      FROM reviews
      WHERE "installationId" = ${installationId}
        AND "createdAt" >= ${since}
      GROUP BY day
      ORDER BY day DESC
    `;
    return rows.map((r) => ({
      day: r.day,
      totalUsd: Number(r.total_usd),
      reviewCount: Number(r.review_count),
    }));
  }
}
