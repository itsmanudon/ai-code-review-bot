import { Module } from '@nestjs/common';
import { FeedbackModule } from '../feedback/feedback.module';
import { WebhookController } from './webhook.controller';
import { WebhookDedupeService } from './webhook-dedupe.service';

@Module({
  imports: [FeedbackModule],
  controllers: [WebhookController],
  providers: [WebhookDedupeService],
})
export class WebhookModule {}
