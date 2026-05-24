/**
 * Per-million-token pricing (USD) for input, cache writes, cache reads, and output.
 * Cache writes use the 5-minute TTL rate (1.25x base input). 1h TTL is 2x.
 * Source: shared/models.md in the claude-api skill (cutoff 2026-04-29).
 *
 * If you migrate a model to a new tier or add a new model, update here too.
 * Unknown models fall back to Sonnet 4.6 pricing with a warning at call time.
 */
export interface ModelPricing {
  inputPerMillion: number;
  cacheWritePerMillion: number;
  cacheReadPerMillion: number;
  outputPerMillion: number;
}

export const MODEL_PRICING: Record<string, ModelPricing> = {
  'claude-opus-4-7': {
    inputPerMillion: 5,
    cacheWritePerMillion: 6.25,
    cacheReadPerMillion: 0.5,
    outputPerMillion: 25,
  },
  'claude-opus-4-6': {
    inputPerMillion: 5,
    cacheWritePerMillion: 6.25,
    cacheReadPerMillion: 0.5,
    outputPerMillion: 25,
  },
  'claude-sonnet-4-6': {
    inputPerMillion: 3,
    cacheWritePerMillion: 3.75,
    cacheReadPerMillion: 0.3,
    outputPerMillion: 15,
  },
  'claude-haiku-4-5': {
    inputPerMillion: 1,
    cacheWritePerMillion: 1.25,
    cacheReadPerMillion: 0.1,
    outputPerMillion: 5,
  },
};

export interface TokenUsage {
  inputTokens: number;
  cacheCreationInputTokens: number;
  cacheReadInputTokens: number;
  outputTokens: number;
}

export function computeCostUsd(model: string, usage: TokenUsage): number {
  const pricing = MODEL_PRICING[model] ?? MODEL_PRICING['claude-sonnet-4-6'];
  return (
    (usage.inputTokens * pricing.inputPerMillion) / 1_000_000 +
    (usage.cacheCreationInputTokens * pricing.cacheWritePerMillion) / 1_000_000 +
    (usage.cacheReadInputTokens * pricing.cacheReadPerMillion) / 1_000_000 +
    (usage.outputTokens * pricing.outputPerMillion) / 1_000_000
  );
}
