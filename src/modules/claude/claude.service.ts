import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Anthropic from '@anthropic-ai/sdk';
import { MetricsService } from '../../observability/metrics.service';
import { computeCostUsd, TokenUsage } from './pricing';
import { CompleteOptions, CompleteResult } from './types';

const DEFAULT_MAX_TOKENS = 16_000;

@Injectable()
export class ClaudeService {
  private readonly logger = new Logger(ClaudeService.name);
  private readonly client: Anthropic;
  private readonly defaultModel: string;

  constructor(
    config: ConfigService,
    private readonly metrics: MetricsService,
  ) {
    this.client = new Anthropic({
      apiKey: config.getOrThrow<string>('ANTHROPIC_API_KEY'),
      maxRetries: config.get<number>('ANTHROPIC_MAX_RETRIES', 3),
    });
    this.defaultModel = config.getOrThrow<string>('ANTHROPIC_DEFAULT_MODEL');
  }

  async complete(opts: CompleteOptions): Promise<CompleteResult> {
    const model = opts.model ?? this.defaultModel;
    const maxTokens = opts.maxTokens ?? DEFAULT_MAX_TOKENS;

    const params: Anthropic.MessageCreateParamsNonStreaming = {
      model,
      max_tokens: maxTokens,
      system: [
        {
          type: 'text',
          text: opts.systemPrompt,
          cache_control: { type: 'ephemeral' },
        },
      ],
      messages: [{ role: 'user', content: opts.userMessage }],
    };

    if (opts.outputSchema) {
      (params as unknown as Record<string, unknown>).output_config = {
        format: { type: 'json_schema', schema: opts.outputSchema },
      };
    }

    const response = await this.callWithTypedErrors(params);

    const text = response.content
      .filter((b): b is Anthropic.TextBlock => b.type === 'text')
      .map((b) => b.text)
      .join('');

    const usage: TokenUsage = {
      inputTokens: response.usage.input_tokens,
      cacheCreationInputTokens: response.usage.cache_creation_input_tokens ?? 0,
      cacheReadInputTokens: response.usage.cache_read_input_tokens ?? 0,
      outputTokens: response.usage.output_tokens,
    };
    const costUsd = computeCostUsd(model, usage);

    let parsed: unknown = null;
    if (opts.outputSchema && text.length > 0) {
      try {
        parsed = JSON.parse(text);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        throw new Error(`Claude returned non-JSON output despite output_schema: ${message}`);
      }
    }

    this.metrics.recordClaudeUsage(usage);

    this.logger.debug(
      `model=${model} stop=${response.stop_reason} in=${usage.inputTokens} cache_w=${usage.cacheCreationInputTokens} cache_r=${usage.cacheReadInputTokens} out=${usage.outputTokens} cost=$${costUsd.toFixed(6)}`,
    );

    return { model, text, parsed, usage, costUsd, stopReason: response.stop_reason };
  }

  private async callWithTypedErrors(
    params: Anthropic.MessageCreateParamsNonStreaming,
  ): Promise<Anthropic.Message> {
    try {
      return await this.client.messages.create(params);
    } catch (err) {
      if (err instanceof Anthropic.RateLimitError) {
        this.logger.warn(`Anthropic rate limited (model=${params.model})`);
      } else if (err instanceof Anthropic.APIError) {
        // status 529 = overloaded; status 5xx = transient server error; both retryable by caller.
        this.logger.error(`Anthropic API error ${err.status} (type=${err.type}): ${err.message}`);
      }
      throw err;
    }
  }
}
