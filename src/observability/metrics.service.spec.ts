import { Test } from '@nestjs/testing';
import {
  PrometheusModule,
  makeCounterProvider,
  makeHistogramProvider,
} from '@willsoto/nestjs-prometheus';
import { register } from 'prom-client';
import {
  MetricsService,
  METRIC_CLAUDE_COST_USD,
  METRIC_CLAUDE_TOKENS,
  METRIC_REVIEW_DURATION,
  METRIC_REVIEWS_TOTAL,
} from './metrics.service';

describe('MetricsService', () => {
  let svc: MetricsService;

  beforeEach(async () => {
    register.clear();
    const moduleRef = await Test.createTestingModule({
      imports: [PrometheusModule.register({ defaultMetrics: { enabled: false } })],
      providers: [
        makeCounterProvider({
          name: METRIC_REVIEWS_TOTAL,
          help: 'Total reviews by outcome',
          labelNames: ['outcome'],
        }),
        makeHistogramProvider({
          name: METRIC_REVIEW_DURATION,
          help: 'Review duration in seconds',
          buckets: [1, 5, 10, 30, 60, 120, 300],
        }),
        makeCounterProvider({
          name: METRIC_CLAUDE_TOKENS,
          help: 'Claude token counters by kind',
          labelNames: ['kind'],
        }),
        makeCounterProvider({
          name: METRIC_CLAUDE_COST_USD,
          help: 'Claude USD cost by installation',
          labelNames: ['installation'],
        }),
        MetricsService,
      ],
    }).compile();
    svc = moduleRef.get(MetricsService);
  });

  it('increments reviews_total and observes duration', async () => {
    svc.recordReview('completed', 12_345);
    svc.recordReview('failed', 9_999);
    const out = await register.metrics();
    expect(out).toMatch(/reviews_total\{outcome="completed"\} 1/);
    expect(out).toMatch(/reviews_total\{outcome="failed"\} 1/);
    expect(out).toMatch(/review_duration_seconds_count 2/);
  });

  it('splits Claude tokens by kind', async () => {
    svc.recordClaudeUsage({
      inputTokens: 100,
      outputTokens: 50,
      cacheCreationInputTokens: 10,
      cacheReadInputTokens: 5,
    });
    const out = await register.metrics();
    expect(out).toMatch(/claude_tokens_total\{kind="input"\} 100/);
    expect(out).toMatch(/claude_tokens_total\{kind="output"\} 50/);
    expect(out).toMatch(/claude_tokens_total\{kind="cache_creation"\} 10/);
    expect(out).toMatch(/claude_tokens_total\{kind="cache_read"\} 5/);
  });

  it('accumulates cost per installation', async () => {
    svc.recordClaudeCost(1, 0.05);
    svc.recordClaudeCost(1, 0.02);
    svc.recordClaudeCost(2, 0.1);
    const out = await register.metrics();
    expect(out).toMatch(/claude_cost_usd_total\{installation="1"\} 0\.07/);
    expect(out).toMatch(/claude_cost_usd_total\{installation="2"\} 0\.1/);
  });
});
