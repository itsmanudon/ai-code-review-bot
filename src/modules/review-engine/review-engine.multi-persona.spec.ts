import { ConfigService } from '@nestjs/config';
import { ClaudeService } from '../claude/claude.service';
import { PullRequestContext } from '../github/types';
import { ReviewChunker } from './chunker';
import { ContextResolver } from './context-resolver';
import { ReviewEngineService } from './review-engine.service';

function stubResolver(): ContextResolver {
  return {
    resolve: jest.fn().mockResolvedValue({ files: [], unresolved: [] }),
  } as unknown as ContextResolver;
}

function stubConfig(): ConfigService {
  return {
    get: jest.fn((key: string, def: unknown) =>
      key === 'MULTI_PERSONA_REVIEW_ENABLED' ? 'true' : def,
    ),
  } as unknown as ConfigService;
}

function ctx(): PullRequestContext {
  return {
    owner: 'acme',
    repo: 'app',
    prNumber: 1,
    metadata: {
      title: 'add caching',
      body: '',
      author: 'octocat',
      draft: false,
      baseSha: 'b'.repeat(40),
      headSha: 'h'.repeat(40),
      baseRef: 'main',
      headRef: 'feat',
    },
    files: [
      {
        path: 'src/auth.ts',
        status: 'modified',
        additions: 5,
        deletions: 1,
        patch: '@@ -1 +1,5 @@\n+const token = ...',
      },
    ],
    totalFiles: 1,
    truncated: false,
  };
}

interface PersonaResponse {
  summary: string;
  findings: Array<{
    file: string;
    line: number;
    severity: string;
    category: string;
    message: string;
  }>;
  overall_recommendation: string;
}

function claudeWithSequence(
  responsesBySystemPrompt: (systemPrompt: string) => PersonaResponse,
): ClaudeService {
  return {
    complete: jest.fn(async (opts: { systemPrompt: string }) => {
      const parsed = responsesBySystemPrompt(opts.systemPrompt);
      return {
        model: 'claude-sonnet-4-6',
        text: JSON.stringify(parsed),
        parsed,
        usage: {
          inputTokens: 100,
          cacheCreationInputTokens: 0,
          cacheReadInputTokens: 0,
          outputTokens: 50,
        },
        costUsd: 0.001,
        stopReason: 'end_turn',
      };
    }),
  } as unknown as ClaudeService;
}

describe('ReviewEngineService — multi-persona', () => {
  it('fans out to three personas in parallel and tags findings with the producing persona', async () => {
    const personaResponses: Record<string, PersonaResponse> = {
      security: {
        summary: 'Token persisted in plaintext.',
        findings: [
          {
            file: 'src/auth.ts',
            line: 3,
            severity: 'blocker',
            category: 'security',
            message: 'Token stored in plaintext on disk',
          },
        ],
        overall_recommendation: 'request_changes',
      },
      performance: {
        summary: 'Cache lookups look fine.',
        findings: [],
        overall_recommendation: 'approve',
      },
      maintainability: {
        summary: 'Name "x" is unclear.',
        findings: [
          {
            file: 'src/auth.ts',
            line: 5,
            severity: 'nit',
            category: 'maintainability',
            message: 'Rename x to refreshToken',
          },
        ],
        overall_recommendation: 'comment',
      },
    };

    const claude = claudeWithSequence((systemPrompt) => {
      if (/Security-focused/i.test(systemPrompt)) return personaResponses.security;
      if (/Performance-focused/i.test(systemPrompt)) return personaResponses.performance;
      return personaResponses.maintainability;
    });

    const engine = new ReviewEngineService(
      claude,
      new ReviewChunker(),
      stubResolver(),
      stubConfig(),
    );
    const result = await engine.review(ctx(), 1);

    // 3 personas × 1 chunk = 3 Claude calls
    expect((claude.complete as jest.Mock).mock.calls).toHaveLength(3);

    // Persona tags landed on findings
    const byPath = new Map(result.findings.map((f) => [f.message, f.persona]));
    expect(byPath.get('Token stored in plaintext on disk')).toBe('security');
    expect(byPath.get('Rename x to refreshToken')).toBe('maintainability');

    expect(result.personas).toEqual(['security', 'performance', 'maintainability']);
    expect(result.overall_recommendation).toBe('request_changes');
    expect(result.costUsd).toBeCloseTo(0.003, 10);

    // Token totals roll up across all three persona calls (100 in / 50 out each).
    expect(result.usage.inputTokens).toBe(300);
    expect(result.usage.outputTokens).toBe(150);

    // Summary groups by persona
    expect(result.summary).toContain('**Security:**');
    expect(result.summary).toContain('**Performance:**');
    expect(result.summary).toContain('**Maintainability:**');
  });

  it('keeps the highest-severity duplicate when two personas flag the same line', async () => {
    const claude = claudeWithSequence((systemPrompt) => {
      const sameLine = {
        file: 'src/auth.ts',
        line: 3,
        message: 'Token stored unsafely', // same after normalization
      };
      if (/Security-focused/i.test(systemPrompt)) {
        return {
          summary: 's',
          findings: [{ ...sameLine, severity: 'blocker', category: 'security' }],
          overall_recommendation: 'request_changes',
        };
      }
      if (/Performance-focused/i.test(systemPrompt)) {
        return { summary: '', findings: [], overall_recommendation: 'approve' };
      }
      // Maintainability — same finding, lower severity. Should be dropped.
      return {
        summary: 'm',
        findings: [{ ...sameLine, severity: 'nit', category: 'maintainability' }],
        overall_recommendation: 'comment',
      };
    });

    const engine = new ReviewEngineService(
      claude,
      new ReviewChunker(),
      stubResolver(),
      stubConfig(),
    );
    const result = await engine.review(ctx(), 1);

    expect(result.findings).toHaveLength(1);
    expect(result.findings[0].severity).toBe('blocker');
    expect(result.findings[0].persona).toBe('security');
  });

  it('falls back to a single generalist call when multi-persona is disabled', async () => {
    const claude = claudeWithSequence(() => ({
      summary: 'looks good',
      findings: [],
      overall_recommendation: 'approve',
    }));

    const disabled = {
      get: jest.fn((k: string, def: unknown) =>
        k === 'MULTI_PERSONA_REVIEW_ENABLED' ? 'false' : def,
      ),
    } as unknown as ConfigService;

    const engine = new ReviewEngineService(claude, new ReviewChunker(), stubResolver(), disabled);
    const result = await engine.review(ctx(), 1);

    expect((claude.complete as jest.Mock).mock.calls).toHaveLength(1);
    expect(result.personas).toEqual(['generalist']);
  });

  it('selects maintainability-only for a docs-only PR', async () => {
    const docCtx = ctx();
    docCtx.files = [
      {
        path: 'README.md',
        status: 'modified',
        additions: 3,
        deletions: 1,
        patch: '@@\n+# Hi',
      },
    ];
    const claude = claudeWithSequence(() => ({
      summary: 'docs look fine',
      findings: [],
      overall_recommendation: 'approve',
    }));
    const engine = new ReviewEngineService(
      claude,
      new ReviewChunker(),
      stubResolver(),
      stubConfig(),
    );
    const result = await engine.review(docCtx, 1);

    expect((claude.complete as jest.Mock).mock.calls).toHaveLength(1);
    expect(result.personas).toEqual(['maintainability']);
  });
});
