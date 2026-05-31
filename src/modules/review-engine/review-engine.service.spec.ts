import { ConfigService } from '@nestjs/config';
import { ClaudeService } from '../claude/claude.service';
import { PullRequestContext } from '../github/types';
import { ReviewChunker } from './chunker';
import { ContextResolver } from './context-resolver';
import { ReviewEngineService } from './review-engine.service';
import { PROMPT_VERSION } from './prompt';

function stubResolver(): ContextResolver {
  return {
    resolve: jest.fn().mockResolvedValue({ files: [], unresolved: [] }),
  } as unknown as ContextResolver;
}

function stubConfig(multiPersona = 'false'): ConfigService {
  return {
    get: jest.fn((key: string, def: unknown) => {
      if (key === 'MULTI_PERSONA_REVIEW_ENABLED') return multiPersona;
      if (key === 'ANTHROPIC_DEFAULT_MODEL') return 'claude-sonnet-4-6';
      return def;
    }),
    getOrThrow: jest.fn().mockReturnValue('claude-sonnet-4-6'),
  } as unknown as ConfigService;
}

function makeCtx(): PullRequestContext {
  return {
    owner: 'acme',
    repo: 'app',
    prNumber: 1,
    metadata: {
      title: 'fix bug',
      body: 'fixes the thing',
      author: 'octocat',
      draft: false,
      baseSha: 'b'.repeat(40),
      headSha: 'h'.repeat(40),
      baseRef: 'main',
      headRef: 'feat',
    },
    files: [
      {
        path: 'src/a.ts',
        status: 'modified',
        additions: 2,
        deletions: 1,
        patch: '@@ -1 +1,2 @@\n+a',
      },
    ],
    totalFiles: 1,
    truncated: false,
  };
}

function mockClaude(returns: object) {
  return {
    complete: jest.fn().mockResolvedValue({
      model: 'claude-sonnet-4-6',
      text: JSON.stringify(returns),
      parsed: returns,
      usage: {
        inputTokens: 100,
        cacheCreationInputTokens: 0,
        cacheReadInputTokens: 0,
        outputTokens: 50,
      },
      costUsd: 0.001,
      stopReason: 'end_turn',
    }),
  } as unknown as ClaudeService;
}

describe('ReviewEngineService', () => {
  it('returns an empty review when no files survive filtering', async () => {
    const ctx = makeCtx();
    ctx.files = [
      {
        path: 'package-lock.json',
        status: 'modified',
        additions: 99,
        deletions: 50,
        patch: '@@ -1 +1 @@\n+x',
      },
    ];
    const claude = { complete: jest.fn() } as unknown as ClaudeService;
    const engine = new ReviewEngineService(
      claude,
      new ReviewChunker(),
      stubResolver(),
      stubConfig(),
    );

    const result = await engine.review(ctx, 1);

    expect(result.findings).toHaveLength(0);
    expect(result.chunks).toBe(0);
    expect(result.costUsd).toBe(0);
    expect(result.skippedFiles).toEqual(['package-lock.json']);
    expect(result.overall_recommendation).toBe('approve');
    expect(claude.complete).not.toHaveBeenCalled();
  });

  it('passes a single chunk through and propagates the claude result', async () => {
    const claudeOutput = {
      summary: 'one concern found',
      findings: [
        {
          file: 'src/a.ts',
          line: 5,
          severity: 'concern',
          category: 'bug',
          message: 'off-by-one',
        },
      ],
      overall_recommendation: 'comment',
    };
    const claude = mockClaude(claudeOutput);
    const engine = new ReviewEngineService(
      claude,
      new ReviewChunker(),
      stubResolver(),
      stubConfig(),
    );

    const result = await engine.review(makeCtx(), 1);

    expect(claude.complete).toHaveBeenCalledTimes(1);
    expect(result.summary).toBe('one concern found');
    expect(result.findings).toHaveLength(1);
    expect(result.overall_recommendation).toBe('comment');
    expect(result.chunks).toBe(1);
    expect(result.costUsd).toBe(0.001);
    expect(result.model).toBe('claude-sonnet-4-6');
    expect(result.promptVersion).toBe(PROMPT_VERSION);
  });

  it('escalates the overall recommendation to the strongest across chunks', async () => {
    const ctx = makeCtx();
    // Two big files that won't fit together → 2 chunks.
    ctx.files = [
      {
        path: 'src/big1.ts',
        status: 'modified',
        additions: 1000,
        deletions: 100,
        patch: 'x'.repeat(100_000),
      },
      {
        path: 'src/big2.ts',
        status: 'modified',
        additions: 1000,
        deletions: 100,
        patch: 'y'.repeat(100_000),
      },
    ];
    ctx.totalFiles = 2;

    const claude = {
      complete: jest
        .fn()
        .mockResolvedValueOnce({
          model: 'claude-sonnet-4-6',
          text: '',
          parsed: { summary: 's1', findings: [], overall_recommendation: 'comment' },
          usage: {
            inputTokens: 1,
            cacheCreationInputTokens: 0,
            cacheReadInputTokens: 0,
            outputTokens: 1,
          },
          costUsd: 0.001,
          stopReason: 'end_turn',
        })
        .mockResolvedValueOnce({
          model: 'claude-sonnet-4-6',
          text: '',
          parsed: {
            summary: 's2',
            findings: [
              {
                file: 'src/big2.ts',
                line: 1,
                severity: 'blocker',
                category: 'security',
                message: 'auth bypass',
              },
            ],
            overall_recommendation: 'request_changes',
          },
          usage: {
            inputTokens: 1,
            cacheCreationInputTokens: 0,
            cacheReadInputTokens: 0,
            outputTokens: 1,
          },
          costUsd: 0.002,
          stopReason: 'end_turn',
        }),
    } as unknown as ClaudeService;

    const engine = new ReviewEngineService(
      claude,
      new ReviewChunker(),
      stubResolver(),
      stubConfig(),
    );
    const result = await engine.review(ctx, 1);

    expect(claude.complete).toHaveBeenCalledTimes(2);
    expect(result.chunks).toBe(2);
    expect(result.overall_recommendation).toBe('request_changes');
    expect(result.costUsd).toBeCloseTo(0.003, 10);
    expect(result.findings).toHaveLength(1);
    expect(result.summary).toContain('Chunk 1');
    expect(result.summary).toContain('Chunk 2');
  });

  it('dedupes identical findings across chunks', async () => {
    const ctx = makeCtx();
    ctx.files = [
      {
        path: 'src/big1.ts',
        status: 'modified',
        additions: 1,
        deletions: 1,
        patch: 'a'.repeat(100_000),
      },
      {
        path: 'src/big2.ts',
        status: 'modified',
        additions: 1,
        deletions: 1,
        patch: 'b'.repeat(100_000),
      },
    ];

    const dupe = {
      file: 'src/shared.ts',
      line: 10,
      severity: 'concern',
      category: 'bug',
      message: 'unhandled error',
    };
    const claude = {
      complete: jest.fn().mockResolvedValue({
        model: 'm',
        text: '',
        parsed: { summary: '', findings: [dupe], overall_recommendation: 'comment' },
        usage: {
          inputTokens: 1,
          cacheCreationInputTokens: 0,
          cacheReadInputTokens: 0,
          outputTokens: 1,
        },
        costUsd: 0.001,
        stopReason: 'end_turn',
      }),
    } as unknown as ClaudeService;

    const engine = new ReviewEngineService(
      claude,
      new ReviewChunker(),
      stubResolver(),
      stubConfig(),
    );
    const result = await engine.review(ctx, 1);

    expect(result.findings).toHaveLength(1);
  });

  it('throws a helpful error when Claude returns schema-invalid JSON', async () => {
    const claude = mockClaude({ summary: 'no findings field' });
    const engine = new ReviewEngineService(
      claude,
      new ReviewChunker(),
      stubResolver(),
      stubConfig(),
    );
    await expect(engine.review(makeCtx(), 1)).rejects.toThrow(/schema validation/);
  });
});
