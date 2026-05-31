import { Test } from '@nestjs/testing';
import { ReviewArtifact } from '../review-engine/types';
import { GithubAuthService } from './github-auth.service';
import { GithubReviewService, BOT_REVIEW_MARKER } from './github-review.service';
import { PullRequestContext } from './types';

function makeCtx(): PullRequestContext {
  return {
    owner: 'acme',
    repo: 'app',
    prNumber: 7,
    metadata: {
      title: 't',
      body: 'b',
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
        additions: 3,
        deletions: 1,
        patch: '@@ -1 +5,10 @@\n+x',
      },
    ],
    totalFiles: 1,
    truncated: false,
  };
}

function makeArtifact(overrides: Partial<ReviewArtifact> = {}): ReviewArtifact {
  return {
    summary: 'all good except one off-by-one',
    findings: [],
    overall_recommendation: 'comment',
    model: 'claude-sonnet-4-6',
    promptVersion: 'v1.0.0',
    costUsd: 0.012,
    usage: {
      inputTokens: 0,
      cacheCreationInputTokens: 0,
      cacheReadInputTokens: 0,
      outputTokens: 0,
    },
    chunks: 1,
    skippedFiles: [],
    personas: ['generalist'],
    ...overrides,
  };
}

function makeOctokit(overrides: { reviews?: Array<Record<string, unknown>> } = {}) {
  const createReview = jest.fn().mockResolvedValue({ data: { id: 555 } });
  const dismissReview = jest.fn().mockResolvedValue({ data: {} });
  const reviews = overrides.reviews ?? [];
  return {
    pulls: { createReview, dismissReview, listReviews: 'listReviews' as unknown },
    paginate: jest.fn().mockResolvedValue(reviews),
    _spies: { createReview, dismissReview },
  };
}

async function buildService(octokit: ReturnType<typeof makeOctokit>): Promise<GithubReviewService> {
  const moduleRef = await Test.createTestingModule({
    providers: [
      GithubReviewService,
      {
        provide: GithubAuthService,
        useValue: { forInstallation: jest.fn().mockReturnValue(octokit) },
      },
    ],
  }).compile();
  return moduleRef.get(GithubReviewService);
}

describe('GithubReviewService', () => {
  it('posts an APPROVE review with no findings', async () => {
    const octokit = makeOctokit();
    const svc = await buildService(octokit);

    await svc.postReview(makeCtx(), makeArtifact({ overall_recommendation: 'approve' }), 1);

    expect(octokit._spies.createReview).toHaveBeenCalledTimes(1);
    const args = octokit._spies.createReview.mock.calls[0][0];
    expect(args.event).toBe('APPROVE');
    expect(args.comments).toEqual([]);
    expect(args.body).toContain(BOT_REVIEW_MARKER);
    expect(args.body).toMatch(/Reviewed by \*\*ai-code-review-bot\*\*/);
    expect(args.commit_id).toBe('h'.repeat(40));
  });

  it('maps recommendation → event for all three cases', async () => {
    for (const [rec, event] of [
      ['approve', 'APPROVE'],
      ['comment', 'COMMENT'],
      ['request_changes', 'REQUEST_CHANGES'],
    ] as const) {
      const octokit = makeOctokit();
      const svc = await buildService(octokit);
      await svc.postReview(makeCtx(), makeArtifact({ overall_recommendation: rec }), 1);
      expect(octokit._spies.createReview.mock.calls[0][0].event).toBe(event);
    }
  });

  it('creates inline comments for findings inside a hunk', async () => {
    const octokit = makeOctokit();
    const svc = await buildService(octokit);

    await svc.postReview(
      makeCtx(),
      makeArtifact({
        findings: [
          {
            file: 'src/a.ts',
            line: 7, // inside hunk +5,10 (covers 5..14)
            severity: 'concern',
            category: 'bug',
            message: 'null check missing',
          },
        ],
      }),
      1,
    );

    const args = octokit._spies.createReview.mock.calls[0][0];
    expect(args.comments).toHaveLength(1);
    expect(args.comments[0]).toMatchObject({
      path: 'src/a.ts',
      line: 7,
      side: 'RIGHT',
    });
    expect(args.comments[0].body).toContain('concern');
  });

  it('demotes findings outside any hunk to the summary instead of dropping them', async () => {
    const octokit = makeOctokit();
    const svc = await buildService(octokit);

    const result = await svc.postReview(
      makeCtx(),
      makeArtifact({
        findings: [
          {
            file: 'src/a.ts',
            line: 999, // way outside +5,10 hunk
            severity: 'blocker',
            category: 'security',
            message: 'auth bypass on the catch-all route',
          },
        ],
      }),
      1,
    );

    const args = octokit._spies.createReview.mock.calls[0][0];
    expect(args.comments).toHaveLength(0);
    expect(args.body).toContain('Findings not tied to a diff hunk');
    expect(args.body).toContain('auth bypass');
    expect(result.demotedFindings).toBe(1);
    expect(result.inlineComments).toBe(0);
  });

  it('includes a suggestion block when finding has one', async () => {
    const octokit = makeOctokit();
    const svc = await buildService(octokit);

    await svc.postReview(
      makeCtx(),
      makeArtifact({
        findings: [
          {
            file: 'src/a.ts',
            line: 5,
            severity: 'nit',
            category: 'maintainability',
            message: 'extract constant',
            suggestion: 'const TIMEOUT_MS = 5000;',
          },
        ],
      }),
      1,
    );
    const args = octokit._spies.createReview.mock.calls[0][0];
    expect(args.comments[0].body).toMatch(/```suggestion[\s\S]*TIMEOUT_MS = 5000/);
  });

  it('dismisses prior bot reviews on the same head_sha', async () => {
    const ctx = makeCtx();
    const octokit = makeOctokit({
      reviews: [
        {
          id: 100,
          body: 'something else',
          commit_id: ctx.metadata.headSha,
          state: 'CHANGES_REQUESTED',
        },
        {
          id: 200,
          body: `${BOT_REVIEW_MARKER}\nprior bot review`,
          commit_id: ctx.metadata.headSha,
          state: 'CHANGES_REQUESTED',
        },
        {
          id: 300,
          body: `${BOT_REVIEW_MARKER}\nold bot review on different sha`,
          commit_id: 'old-sha',
          state: 'CHANGES_REQUESTED',
        },
        {
          id: 400,
          body: `${BOT_REVIEW_MARKER}\nalready dismissed`,
          commit_id: ctx.metadata.headSha,
          state: 'DISMISSED',
        },
        {
          id: 500,
          body: `${BOT_REVIEW_MARKER}\ncomment review (cannot dismiss)`,
          commit_id: ctx.metadata.headSha,
          state: 'COMMENTED',
        },
      ],
    });
    const svc = await buildService(octokit);

    const result = await svc.postReview(ctx, makeArtifact(), 1);

    expect(octokit._spies.dismissReview).toHaveBeenCalledTimes(1);
    expect(octokit._spies.dismissReview.mock.calls[0][0].review_id).toBe(200);
    expect(result.dismissedReviewIds).toEqual([200]);
  });

  it('still posts when prior-review dismissal fails', async () => {
    const ctx = makeCtx();
    const octokit = makeOctokit({
      reviews: [
        {
          id: 200,
          body: `${BOT_REVIEW_MARKER}\n`,
          commit_id: ctx.metadata.headSha,
          state: 'CHANGES_REQUESTED',
        },
      ],
    });
    octokit._spies.dismissReview.mockRejectedValueOnce(new Error('forbidden'));
    const svc = await buildService(octokit);

    await expect(svc.postReview(ctx, makeArtifact(), 1)).resolves.toMatchObject({
      reviewId: 555,
      dismissedReviewIds: [],
    });
    expect(octokit._spies.createReview).toHaveBeenCalledTimes(1);
  });

  it('renders the bot signature with model + prompt version + cost', async () => {
    const octokit = makeOctokit();
    const svc = await buildService(octokit);

    await svc.postReview(
      makeCtx(),
      makeArtifact({ model: 'claude-opus-4-7', promptVersion: 'v1.2.3', costUsd: 0.0789 }),
      1,
    );
    const body = octokit._spies.createReview.mock.calls[0][0].body;
    expect(body).toContain('claude-opus-4-7');
    expect(body).toContain('v1.2.3');
    expect(body).toContain('$0.0789');
  });
});
