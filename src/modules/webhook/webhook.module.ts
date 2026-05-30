import { Module } from '@nestjs/common';
import { GithubModule } from '../github/github.module';
import { SlashCommandService } from './slash-command.service';
import { WebhookController } from './webhook.controller';
import { WebhookDedupeService } from './webhook-dedupe.service';

@Module({
  imports: [GithubModule],
  controllers: [WebhookController],
  providers: [WebhookDedupeService, SlashCommandService],
})
export class WebhookModule {}
