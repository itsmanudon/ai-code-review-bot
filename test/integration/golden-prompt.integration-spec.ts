import { ConfigService } from '@nestjs/config';
import { ClaudeService } from '../../src/modules/claude/claude.service';
import { REVIEW_OUTPUT_SCHEMA } from '../../src/modules/review-engine/prompt';

/**
 * Golden / live prompt tests. These hit the REAL Anthropic API and cost money,
 * so they never run in normal CI — only when explicitly opted in:
 *
 *     RUN_LIVE_PROMPT_TESTS=1 ANTHROPIC_API_KEY=sk-ant-... npm run test:integration
 *
 * Purpose: guard the two things unit tests with a mocked SDK can't —
 * (1) prompt caching actually produces cache hits, and (2) the model returns
 * schema-valid structured output for a representative diff.
 */
const LIVE = process.env.RUN_LIVE_PROMPT_TESTS === '1';
const describeLive = LIVE ? describe : describe.skip;

// A long, stable system prompt so it crosses Anthropic's minimum cacheable size.
const SYSTEM_PROMPT = [
  'You are a meticulous senior code reviewer.',
  ...Array.from(
    { length: 80 },
    (_, i) =>
      `Guideline ${i + 1}: prefer correctness over cleverness, flag unguarded edge cases, ` +
      'and never invent issues that the diff does not support.',
  ),
].join('\n');

const DIFF = [
  'File: src/calculator.ts',
  '@@ -1,2 +1,5 @@',
  ' export function add(a: number, b: number) { return a + b; }',
  '+export function div(a: number, b: number) {',
  '+  return a / b;',
  '+}',
  '',
  'Review this diff and return findings as JSON.',
].join('\n');

function liveClaude(): ClaudeService {
  const config = {
    get: (key: string, def?: unknown) =>
      key === 'ANTHROPIC_DEFAULT_MODEL'
        ? (process.env.ANTHROPIC_DEFAULT_MODEL ?? 'claude-sonnet-4-6')
        : def,
    getOrThrow: (key: string) => {
      const v = process.env[key];
      if (!v) throw new Error(`${key} required for live prompt tests`);
      return key === 'ANTHROPIC_DEFAULT_MODEL' ? (process.env[key] ?? 'claude-sonnet-4-6') : v;
    },
  } as unknown as ConfigService;
  const metrics = { recordClaudeUsage: () => undefined } as never;
  return new ClaudeService(config, metrics);
}

describeLive('golden prompt (live Anthropic)', () => {
  it('returns schema-valid structured output and caches the system prompt', async () => {
    const claude = liveClaude();

    const first = await claude.complete({
      systemPrompt: SYSTEM_PROMPT,
      userMessage: DIFF,
      outputSchema: REVIEW_OUTPUT_SCHEMA as unknown as Record<string, unknown>,
    });
    expect(first.parsed).toBeTruthy();
    expect(Array.isArray((first.parsed as { findings: unknown[] }).findings)).toBe(true);

    // Second identical call should read the cached system prompt.
    const second = await claude.complete({
      systemPrompt: SYSTEM_PROMPT,
      userMessage: DIFF,
      outputSchema: REVIEW_OUTPUT_SCHEMA as unknown as Record<string, unknown>,
    });
    expect(second.usage.cacheReadInputTokens).toBeGreaterThan(0);
  }, 120_000);
});
