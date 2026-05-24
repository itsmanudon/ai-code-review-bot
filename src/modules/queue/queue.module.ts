import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { REVIEW_QUEUE_NAME } from './queue.constants';
import { ReviewProducer } from './review.producer';
import { ReviewWorker } from './review.worker';

@Module({
  imports: [BullModule.registerQueue({ name: REVIEW_QUEUE_NAME })],
  providers: [ReviewProducer, ReviewWorker],
  exports: [BullModule],
})
export class QueueModule {}
