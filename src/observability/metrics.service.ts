import { Injectable } from '@nestjs/common';
import { InjectMetric } from '@willsoto/nestjs-prometheus';
import { Counter, Histogram } from 'prom-client';

export const METRIC_REVIEWS_TOTAL = 'reviews_total';
export const METRIC_REVIEW_DURATION = 'review_duration_seconds';
export const METRIC_CLAUDE_TOKENS = 'claude_tokens_total';
export const METRIC_CLAUDE_COST_USD = 'claude_cost_usd_total';

export type ReviewOutcome = 'completed' | 'failed' | 'skipped';
export type TokenKind = 'input' | 'output' | 'cache_read' | 'cache_creation';

@Injectable()
export class MetricsService {
  constructor(
    @InjectMetric(METRIC_REVIEWS_TOTAL) private readonly reviewsTotal: Counter<string>,
    @InjectMetric(METRIC_REVIEW_DURATION) private readonly reviewDuration: Histogram<string>,
    @InjectMetric(METRIC_CLAUDE_TOKENS) private readonly claudeTokens: Counter<string>,
    @InjectMetric(METRIC_CLAUDE_COST_USD) private readonly claudeCostUsd: Counter<string>,
  ) {}

  recordReview(outcome: ReviewOutcome, durationMs: number): void {
    this.reviewsTotal.inc({ outcome });
    this.reviewDuration.observe(durationMs / 1000);
  }

  recordClaudeUsage(usage: {
    inputTokens: number;
    outputTokens: number;
    cacheCreationInputTokens: number;
    cacheReadInputTokens: number;
  }): void {
    this.claudeTokens.inc({ kind: 'input' }, usage.inputTokens);
    this.claudeTokens.inc({ kind: 'output' }, usage.outputTokens);
    this.claudeTokens.inc({ kind: 'cache_creation' }, usage.cacheCreationInputTokens);
    this.claudeTokens.inc({ kind: 'cache_read' }, usage.cacheReadInputTokens);
  }

  recordClaudeCost(installationId: number | string, costUsd: number): void {
    this.claudeCostUsd.inc({ installation: String(installationId) }, costUsd);
  }
}
