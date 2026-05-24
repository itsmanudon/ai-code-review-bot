import { Module } from '@nestjs/common';
import { WebhookController } from './webhook.controller';
import { WebhookDedupeService } from './webhook-dedupe.service';

@Module({
  controllers: [WebhookController],
  providers: [WebhookDedupeService],
})
export class WebhookModule {}
