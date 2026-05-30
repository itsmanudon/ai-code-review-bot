import { Injectable, Logger } from '@nestjs/common';
import { FeedbackReaction } from '@prisma/client';
import { ReviewRepository } from '../../persistence/review.repository';

export interface ReviewCommentReply {
  /** The parent comment id this reply is in response to (in_reply_to_id). */
  parentCommentId: number;
  replyingUser: string;
  /** Treated as a heuristic signal for sentiment in a follow-up. */
  body?: string;
}

export interface ReviewThreadResolved {
  /** All review-comment ids on the thread — the head comment plus replies. */
  commentIds: number[];
  resolvedBy: string;
}

/**
 * Captures author feedback on bot findings.
 *
 * v1 maps every action to a single `acknowledged` reaction. The richer
 * classification described in #21 (addressed / dismissed / disputed) needs
 * push-diff comparison (overlaps with #23) and sentiment analysis; both
 * deferred to follow-ups. The point of capture-now is to start collecting
 * the signal so the measurement layer has data to learn from.
 */
@Injectable()
export class FeedbackService {
  private readonly logger = new Logger(FeedbackService.name);

  constructor(private readonly reviews: ReviewRepository) {}

  /**
   * Author replied to a bot inline finding. Treat as acknowledgement of the
   * issue (engaged enough to reply); a v2 sentiment pass can split this into
   * acknowledged vs disputed.
   */
  async handleReply(opts: ReviewCommentReply): Promise<void> {
    const finding = await this.reviews.recordFeedbackByCommentId(
      BigInt(opts.parentCommentId),
      FeedbackReaction.acknowledged,
      opts.replyingUser,
    );
    if (!finding) {
      // Most replies aren't on bot comments — drop silently to avoid log spam.
      return;
    }
    this.logger.log(
      `feedback recorded: comment=${opts.parentCommentId} reaction=acknowledged by=${opts.replyingUser}`,
    );
  }

  /**
   * Author resolved a review thread. Each comment on that thread that maps
   * to a bot finding is marked `acknowledged`. (Without push-diff comparison
   * we can't distinguish "addressed by a fix" from "dismissed without
   * changes" — both are acknowledgements that the author saw the finding.)
   */
  async handleThreadResolved(opts: ReviewThreadResolved): Promise<void> {
    let recorded = 0;
    for (const commentId of opts.commentIds) {
      const found = await this.reviews.recordFeedbackByCommentId(
        BigInt(commentId),
        FeedbackReaction.acknowledged,
        opts.resolvedBy,
      );
      if (found) recorded++;
    }
    if (recorded > 0) {
      this.logger.log(
        `thread resolved: ${recorded}/${opts.commentIds.length} findings marked acknowledged by ${opts.resolvedBy}`,
      );
    }
  }
}
