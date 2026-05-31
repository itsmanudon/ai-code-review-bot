import { Module } from '@nestjs/common';
import { FeedbackModule } from '../feedback/feedback.module';
import { GithubModule } from '../github/github.module';
import { SlashCommandService } from './slash-command.service';
import { WebhookController } from './webhook.controller';
import { WebhookDedupeService } from './webhook-dedupe.service';

@Module({
  imports: [FeedbackModule, GithubModule],
  controllers: [WebhookController],
  providers: [WebhookDedupeService, SlashCommandService],
})
export class WebhookModule {}
