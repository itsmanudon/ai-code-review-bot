import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { Job } from 'bullmq';
import { PrReviewRequestedPayload } from '../../events/types';
import { REVIEW_QUEUE_NAME } from './queue.constants';

const concurrency = Math.max(1, Number(process.env.BULL_CONCURRENCY ?? 5));

@Processor(REVIEW_QUEUE_NAME, { concurrency })
export class ReviewWorker extends WorkerHost {
  private readonly logger = new Logger(ReviewWorker.name);

  async process(job: Job<PrReviewRequestedPayload>): Promise<void> {
    const p = job.data;
    this.logger.log(
      `would review ${p.owner}/${p.repo}#${p.prNumber} @ ${p.headSha.slice(0, 7)} ` +
        `(action=${p.action}, delivery=${p.deliveryId}) — pipeline pending #6/#8/#9`,
    );
  }
}
