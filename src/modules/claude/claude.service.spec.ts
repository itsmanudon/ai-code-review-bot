import { Test } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import Anthropic from '@anthropic-ai/sdk';
import { MetricsService } from '../../observability/metrics.service';
import { ClaudeService } from './claude.service';
import { computeCostUsd } from './pricing';

function stubMetrics(): MetricsService {
  return {
    recordReview: jest.fn(),
    recordClaudeUsage: jest.fn(),
    recordClaudeCost: jest.fn(),
  } as unknown as MetricsService;
}

// Use a real Anthropic client constructor so the SDK validates the API key shape,
// then stub messages.create per-test.
function spyOnCreate(svc: ClaudeService, response: Partial<Anthropic.Message>): jest.SpyInstance {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const client = (svc as unknown as { client: Anthropic }).client;
  return jest.spyOn(client.messages, 'create').mockResolvedValue(response as Anthropic.Message);
}

async function buildService(model = 'claude-sonnet-4-6'): Promise<ClaudeService> {
  const moduleRef = await Test.createTestingModule({
    providers: [
      ClaudeService,
      {
        provide: ConfigService,
        useValue: {
          getOrThrow: jest.fn((key: string) => {
            if (key === 'ANTHROPIC_API_KEY') return 'sk-ant-test-stub';
            if (key === 'ANTHROPIC_DEFAULT_MODEL') return model;
            throw new Error(`unexpected key ${key}`);
          }),
          get: jest.fn((key: string, def: unknown) => {
            if (key === 'ANTHROPIC_MAX_RETRIES') return 3;
            return def;
          }),
        },
      },
      { provide: MetricsService, useValue: stubMetrics() },
    ],
  }).compile();
  return moduleRef.get(ClaudeService);
}

describe('ClaudeService', () => {
  it('forwards system + user, attaches cache_control, and returns text + cost', async () => {
    const svc = await buildService();
    const create = spyOnCreate(svc, {
      content: [{ type: 'text', text: 'hello' } as Anthropic.TextBlock],
      stop_reason: 'end_turn',
      usage: {
        input_tokens: 100,
        cache_creation_input_tokens: 0,
        cache_read_input_tokens: 0,
        output_tokens: 50,
      } as Anthropic.Usage,
    });

    const result = await svc.complete({
      systemPrompt: 'you review code',
      userMessage: 'review this',
    });

    expect(create).toHaveBeenCalledTimes(1);
    const params = create.mock.calls[0][0] as Anthropic.MessageCreateParamsNonStreaming;
    expect(params.model).toBe('claude-sonnet-4-6');
    expect(params.max_tokens).toBe(16_000);
    expect(params.system).toEqual([
      { type: 'text', text: 'you review code', cache_control: { type: 'ephemeral' } },
    ]);
    expect(params.messages).toEqual([{ role: 'user', content: 'review this' }]);

    expect(result.text).toBe('hello');
    expect(result.parsed).toBeNull();
    expect(result.usage.inputTokens).toBe(100);
    expect(result.costUsd).toBeCloseTo(
      computeCostUsd('claude-sonnet-4-6', {
        inputTokens: 100,
        cacheCreationInputTokens: 0,
        cacheReadInputTokens: 0,
        outputTokens: 50,
      }),
      10,
    );
  });

  it('reports cache hits in cost when usage includes cache_read tokens', async () => {
    const svc = await buildService();
    spyOnCreate(svc, {
      content: [{ type: 'text', text: 'ok' } as Anthropic.TextBlock],
      stop_reason: 'end_turn',
      usage: {
        input_tokens: 10,
        cache_creation_input_tokens: 0,
        cache_read_input_tokens: 5000,
        output_tokens: 20,
      } as Anthropic.Usage,
    });
    const result = await svc.complete({ systemPrompt: 's', userMessage: 'u' });
    expect(result.usage.cacheReadInputTokens).toBe(5000);
    // Cached reads dominate; cost ≪ what 5000 input tokens at full price would be.
    expect(result.costUsd).toBeLessThan((5000 * 3) / 1_000_000);
  });

  it('parses JSON when outputSchema is provided', async () => {
    const svc = await buildService();
    spyOnCreate(svc, {
      content: [{ type: 'text', text: '{"summary":"ok","findings":[]}' } as Anthropic.TextBlock],
      stop_reason: 'end_turn',
      usage: {
        input_tokens: 1,
        cache_creation_input_tokens: 0,
        cache_read_input_tokens: 0,
        output_tokens: 1,
      } as Anthropic.Usage,
    });
    const result = await svc.complete({
      systemPrompt: 's',
      userMessage: 'u',
      outputSchema: { type: 'object' },
    });
    expect(result.parsed).toEqual({ summary: 'ok', findings: [] });
  });

  it('throws a clear error when JSON parsing fails despite outputSchema', async () => {
    const svc = await buildService();
    spyOnCreate(svc, {
      content: [{ type: 'text', text: 'not json' } as Anthropic.TextBlock],
      stop_reason: 'end_turn',
      usage: {
        input_tokens: 1,
        cache_creation_input_tokens: 0,
        cache_read_input_tokens: 0,
        output_tokens: 1,
      } as Anthropic.Usage,
    });
    await expect(
      svc.complete({ systemPrompt: 's', userMessage: 'u', outputSchema: { type: 'object' } }),
    ).rejects.toThrow(/non-JSON output/);
  });

  it('honors per-call model and maxTokens overrides', async () => {
    const svc = await buildService();
    const create = spyOnCreate(svc, {
      content: [{ type: 'text', text: '' } as Anthropic.TextBlock],
      stop_reason: 'end_turn',
      usage: {
        input_tokens: 0,
        cache_creation_input_tokens: 0,
        cache_read_input_tokens: 0,
        output_tokens: 0,
      } as Anthropic.Usage,
    });
    await svc.complete({
      systemPrompt: 's',
      userMessage: 'u',
      model: 'claude-opus-4-7',
      maxTokens: 4_000,
    });
    const params = create.mock.calls[0][0] as Anthropic.MessageCreateParamsNonStreaming;
    expect(params.model).toBe('claude-opus-4-7');
    expect(params.max_tokens).toBe(4_000);
  });
});
