import { Global, Module } from '@nestjs/common';
import { LoggerModule } from 'nestjs-pino';
import {
  PrometheusModule,
  makeCounterProvider,
  makeHistogramProvider,
} from '@willsoto/nestjs-prometheus';
import { buildLoggerOptions } from './logging.config';
import {
  MetricsService,
  METRIC_CLAUDE_COST_USD,
  METRIC_CLAUDE_TOKENS,
  METRIC_REVIEW_DURATION,
  METRIC_REVIEWS_TOTAL,
} from './metrics.service';

@Global()
@Module({
  imports: [
    LoggerModule.forRoot(buildLoggerOptions()),
    PrometheusModule.register({ path: '/metrics' }),
  ],
  providers: [
    MetricsService,
    makeCounterProvider({
      name: METRIC_REVIEWS_TOTAL,
      help: 'Total reviews completed, failed, or skipped',
      labelNames: ['outcome'],
    }),
    makeHistogramProvider({
      name: METRIC_REVIEW_DURATION,
      help: 'Review pipeline duration in seconds, from job pickup to post-back',
      buckets: [1, 5, 10, 30, 60, 120, 300, 600],
    }),
    makeCounterProvider({
      name: METRIC_CLAUDE_TOKENS,
      help: 'Claude token usage split by input / output / cache_creation / cache_read',
      labelNames: ['kind'],
    }),
    makeCounterProvider({
      name: METRIC_CLAUDE_COST_USD,
      help: 'Cumulative USD cost of Claude calls, labeled by installation',
      labelNames: ['installation'],
    }),
  ],
  exports: [MetricsService],
})
export class ObservabilityModule {}
