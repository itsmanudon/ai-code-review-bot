import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { GithubModule } from '../github/github.module';
import { GuardrailsModule } from '../guardrails/guardrails.module';
import { ReviewEngineModule } from '../review-engine/review-engine.module';
import { REVIEW_QUEUE_NAME } from './queue.constants';
import { ReviewProducer } from './review.producer';
import { ReviewWorker } from './review.worker';

@Module({
  imports: [
    BullModule.registerQueue({ name: REVIEW_QUEUE_NAME }),
    GithubModule,
    ReviewEngineModule,
    GuardrailsModule,
  ],
  providers: [ReviewProducer, ReviewWorker],
  exports: [BullModule],
})
export class QueueModule {}
