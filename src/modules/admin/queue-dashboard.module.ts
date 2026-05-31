import { createBullBoard } from '@bull-board/api';
import { BullMQAdapter } from '@bull-board/api/bullMQAdapter';
import { ExpressAdapter } from '@bull-board/express';
import { BullModule, InjectQueue } from '@nestjs/bullmq';
import { MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Queue } from 'bullmq';
import { REVIEW_QUEUE_NAME } from '../queue/queue.constants';
import { adminBearerMiddleware } from './admin-bearer.middleware';

export const BULL_BOARD_PATH = '/admin/queues';

/**
 * Mounts the Bull Board queue dashboard at /admin/queues (#5), gated by the
 * admin bearer token. Registers the review queue locally so the dashboard binds
 * to the same BullMQ queue the worker consumes.
 */
@Module({
  imports: [BullModule.registerQueue({ name: REVIEW_QUEUE_NAME })],
})
export class QueueDashboardModule implements NestModule {
  constructor(
    @InjectQueue(REVIEW_QUEUE_NAME) private readonly queue: Queue,
    private readonly config: ConfigService,
  ) {}

  configure(consumer: MiddlewareConsumer): void {
    const serverAdapter = new ExpressAdapter();
    serverAdapter.setBasePath(BULL_BOARD_PATH);

    createBullBoard({
      queues: [new BullMQAdapter(this.queue)],
      serverAdapter,
    });

    consumer
      .apply(adminBearerMiddleware(this.config), serverAdapter.getRouter())
      .forRoutes(BULL_BOARD_PATH);
  }
}
