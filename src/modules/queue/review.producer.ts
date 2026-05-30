import { InjectQueue } from '@nestjs/bullmq';
import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { Queue } from 'bullmq';
import { PrReviewRequestedPayload, REVIEW_EVENTS } from '../../events/types';
import { REVIEW_JOB_NAME, REVIEW_QUEUE_NAME } from './queue.constants';

export function buildJobId(payload: PrReviewRequestedPayload): string {
  const base = `${payload.owner}/${payload.repo}:${payload.prNumber}:${payload.headSha}`;
  return payload.jobIdSuffix ? `${base}:${payload.jobIdSuffix}` : base;
}

@Injectable()
export class ReviewProducer {
  private readonly logger = new Logger(ReviewProducer.name);

  constructor(@InjectQueue(REVIEW_QUEUE_NAME) private readonly queue: Queue) {}

  @OnEvent(REVIEW_EVENTS.Requested)
  async onRequested(payload: PrReviewRequestedPayload): Promise<void> {
    const jobId = buildJobId(payload);
    await this.queue.add(REVIEW_JOB_NAME, payload, {
      jobId,
      attempts: 5,
      backoff: { type: 'exponential', delay: 5_000 },
      removeOnComplete: { count: 1_000 },
      removeOnFail: { count: 5_000 },
    });
    this.logger.log(`enqueued ${jobId} (delivery=${payload.deliveryId})`);
  }
}
