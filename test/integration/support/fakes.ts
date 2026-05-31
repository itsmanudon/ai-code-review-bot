import { CompleteOptions, CompleteResult } from '../../../src/modules/claude/types';
import { ReviewResult } from '../../../src/modules/review-engine/types';

/**
 * Deterministic stand-in for ClaudeService. Records every call and returns a
 * fixed, schema-valid review so the orchestration is exercised without burning
 * real API quota or introducing nondeterminism. The default finding is anchored
 * to a line inside the fixture PR's diff hunk so the poster produces a real
 * inline comment.
 */
export const DEFAULT_FAKE_REVIEW: ReviewResult = {
  summary: 'One concern: missing null check before dereference.',
  findings: [
    {
      file: 'src/calculator.ts',
      line: 3,
      severity: 'concern',
      category: 'bug',
      message: 'Potential divide-by-zero — guard `b !== 0` before dividing.',
      suggestion: 'if (b === 0) throw new Error("divide by zero");',
    },
  ],
  overall_recommendation: 'request_changes',
};

export class FakeClaudeService {
  readonly calls: CompleteOptions[] = [];

  constructor(private readonly review: ReviewResult = DEFAULT_FAKE_REVIEW) {}

  async complete(opts: CompleteOptions): Promise<CompleteResult> {
    this.calls.push(opts);
    const text = JSON.stringify(this.review);
    return {
      model: 'claude-sonnet-4-6-fake',
      text,
      parsed: opts.outputSchema ? this.review : null,
      usage: {
        inputTokens: 120,
        cacheCreationInputTokens: 0,
        cacheReadInputTokens: 0,
        outputTokens: 60,
      },
      costUsd: 0.0012,
      stopReason: 'end_turn',
    };
  }
}

interface ReviewRecord {
  id: number;
  body: string;
  commit_id: string;
  state: 'COMMENTED' | 'APPROVED' | 'CHANGES_REQUESTED' | 'DISMISSED';
}

const EVENT_TO_STATE: Record<string, ReviewRecord['state']> = {
  COMMENT: 'COMMENTED',
  APPROVE: 'APPROVED',
  REQUEST_CHANGES: 'CHANGES_REQUESTED',
};

/**
 * In-memory state for the fake GitHub client. `reviews` is mutated by
 * `createReview` so a second review run on the same head SHA can discover and
 * dismiss the prior one — exercising the real idempotency path in
 * GithubReviewService.
 */
export interface FakeGithubState {
  pr: Record<string, unknown>;
  files: Array<Record<string, unknown>>;
  reviews: ReviewRecord[];
  createdReviews: Array<Record<string, unknown> & { id: number }>;
  createdComments: Array<Record<string, unknown> & { id: number }>;
  dismissed: number[];
}

export function createFakeGithubState(
  pr: Record<string, unknown>,
  files: Array<Record<string, unknown>>,
): FakeGithubState {
  return { pr, files, reviews: [], createdReviews: [], createdComments: [], dismissed: [] };
}

/**
 * Minimal Octokit shape covering exactly the endpoints the PR-fetch + poster
 * paths touch. `paginate.iterator` feeds the file list; `paginate` (callable)
 * feeds the prior-reviews list. Write endpoints record into `state` for
 * assertions.
 */
export function createFakeOctokit(state: FakeGithubState) {
  const noop = () => undefined;

  const paginate = Object.assign(
    async () => state.reviews, // used by dismissPriorBotReviews(listReviews)
    {
      iterator: () => ({
        async *[Symbol.asyncIterator]() {
          yield { data: state.files }; // single page is enough for fixtures
        },
      }),
    },
  );

  return {
    pulls: {
      get: jest.fn(async () => ({ data: state.pr })),
      listFiles: noop,
      listReviews: noop,
      createReview: jest.fn(async (params: Record<string, unknown>) => {
        const id = 1000 + state.createdReviews.length;
        state.createdReviews.push({ id, ...params });
        state.reviews.push({
          id,
          body: String(params.body ?? ''),
          commit_id: String(params.commit_id ?? ''),
          state: EVENT_TO_STATE[String(params.event)] ?? 'COMMENTED',
        });
        return { data: { id } };
      }),
      dismissReview: jest.fn(async ({ review_id }: { review_id: number }) => {
        state.dismissed.push(review_id);
        const r = state.reviews.find((x) => x.id === review_id);
        if (r) r.state = 'DISMISSED';
        return { data: {} };
      }),
    },
    issues: {
      createComment: jest.fn(async (params: Record<string, unknown>) => {
        const id = 2000 + state.createdComments.length;
        state.createdComments.push({ id, ...params });
        return { data: { id } };
      }),
    },
    paginate,
  };
}

/** Drop-in for GithubAuthService that always hands back the fake Octokit. */
export class FakeGithubAuthService {
  constructor(private readonly octokit: ReturnType<typeof createFakeOctokit>) {}
  forInstallation() {
    return this.octokit;
  }
}
