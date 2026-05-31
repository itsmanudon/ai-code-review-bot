import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { HttpModule } from '@nestjs/axios';
import { EventEmitterModule } from '@nestjs/event-emitter';
import { BullModule } from '@nestjs/bullmq';
import { validateEnv } from './config/env.validation';
import { EventsModule } from './events/events.module';
import { RedisModule } from './redis/redis.module';
import { HealthModule } from './modules/health/health.module';
import { WebhookModule } from './modules/webhook/webhook.module';
import { QueueModule } from './modules/queue/queue.module';
import { GithubModule } from './modules/github/github.module';
import { ClaudeModule } from './modules/claude/claude.module';
import { ReviewEngineModule } from './modules/review-engine/review-engine.module';
import { PersistenceModule } from './persistence/persistence.module';
import { FeedbackModule } from './modules/feedback/feedback.module';
import { ObservabilityModule } from './observability/observability.module';
import { GuardrailsModule } from './modules/guardrails/guardrails.module';
import { AdminModule } from './modules/admin/admin.module';
import { QueueDashboardModule } from './modules/admin/queue-dashboard.module';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      cache: true,
      validate: validateEnv,
    }),
    HttpModule.register({
      timeout: 10_000,
      maxRedirects: 3,
    }),
    EventEmitterModule.forRoot({
      wildcard: true,
      delimiter: '.',
      maxListeners: 20,
      verboseMemoryLeak: true,
    }),
    BullModule.forRootAsync({
      useFactory: () => {
        const url = process.env.REDIS_URL ?? 'redis://localhost:6379';
        const parsed = new URL(url);
        return {
          connection: {
            host: parsed.hostname,
            port: Number(parsed.port || 6379),
            password: parsed.password || undefined,
            username: parsed.username || undefined,
            lazyConnect: true,
          },
        };
      },
    }),
    ObservabilityModule,
    EventsModule,
    RedisModule,
    PersistenceModule,
    GithubModule,
    ClaudeModule,
    ReviewEngineModule,
    FeedbackModule,
    GuardrailsModule,
    AdminModule,
    QueueDashboardModule,
    HealthModule,
    WebhookModule,
    QueueModule,
  ],
})
export class AppModule {}
