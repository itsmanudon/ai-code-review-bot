import * as crypto from 'crypto';
import { Test } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { INestApplication } from '@nestjs/common';
import { getQueueToken } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { AppModule } from '../../src/app.module';
import { ClaudeService } from '../../src/modules/claude/claude.service';
import { GithubAuthService } from '../../src/modules/github/github-auth.service';
import { PrismaService } from '../../src/persistence/prisma.service';
import { RedisService } from '../../src/redis/redis.service';
import { REVIEW_QUEUE_NAME } from '../../src/modules/queue/queue.constants';
import { startInfra, dockerAvailable, TestInfra } from './support/containers';
import {
  FakeClaudeService,
  FakeGithubAuthService,
  createFakeOctokit,
  createFakeGithubState,
  FakeGithubState,
} from './support/fakes';
import {
  prGetData,
  prFilesData,
  pullRequestWebhook,
  OWNER,
  REPO,
  PR_NUMBER,
  HEAD_SHA,
} from '../fixtures/github/pull-request';

// supertest v7 ships a default export only; require avoids the named/default
// mismatch (same shim the existing e2e spec uses).
// eslint-disable-next-line @typescript-eslint/no-require-imports
const request = require('supertest');

// Integration specs need Docker for the Postgres/Redis containers. On a machine
// without it, skip the whole suite so `npm test` stays green; CI runs them.
const describeIntegration = dockerAvailable() ? describe : describe.skip;

const TERMINAL = new Set(['completed', 'failed', 'skipped']);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function sign(body: string): string {
  const secret = process.env.GITHUB_WEBHOOK_SECRET as string;
  return 'sha256=' + crypto.createHmac('sha256', secret).update(body).digest('hex');
}

function postWebhook(
  app: INestApplication,
  body: object,
  deliveryId: string,
  event = 'pull_request',
) {
  const raw = JSON.stringify(body);
  return request(app.getHttpServer())
    .post('/webhooks/github')
    .set('content-type', 'application/json')
    .set('x-github-event', event)
    .set('x-github-delivery', deliveryId)
    .set('x-hub-signature-256', sign(raw))
    .send(raw);
}

describeIntegration('review pipeline (integration)', () => {
  let infra: TestInfra;
  let app: INestApplication;
  let prisma: PrismaService;
  let queue: Queue;
  let fakeClaude: FakeClaudeService;
  let state: FakeGithubState;

  /** Polls the review row for a coordinate set until it reaches a terminal state. */
  async function pollReview(
    where: { owner: string; repo: string; prNumber: number; headSha: string },
    timeoutMs = 30_000,
  ) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const row = await prisma.review.findFirst({ where, include: { findings: true } });
      if (row && TERMINAL.has(row.status)) return row;
      await sleep(400);
    }
    // Turn an opaque timeout into a diagnosis: queue state + failed-job reasons.
    const counts = await queue.getJobCounts();
    const reasons = (await queue.getFailed()).map((j) => j.failedReason).slice(0, 3);
    const latest = await prisma.review.findFirst({ where });
    throw new Error(
      `no terminal review after ${timeoutMs}ms — jobCounts=${JSON.stringify(counts)} ` +
        `failedReasons=${JSON.stringify(reasons)} latestStatus=${latest?.status ?? 'none'} ` +
        `claudeCalls=${fakeClaude.calls.length} postedReviews=${state.createdReviews.length}`,
    );
  }

  beforeAll(async () => {
    infra = await startInfra();

    // BullMQ and Prisma read process.env late (at init / $connect), so they pick
    // up these container URLs. ConfigModule, however, snapshots env when AppModule
    // is first imported — earlier than this hook runs — so ConfigService keeps the
    // build-time REDIS_URL. We therefore override RedisService below with one bound
    // to the container, instead of relying on the (already-frozen) config value.
    process.env.DATABASE_URL = infra.databaseUrl;
    process.env.REDIS_URL = infra.redisUrl;
    // Production logging = structured JSON, no pino-pretty worker-thread transport,
    // which keeps teardown clean and fast. (read directly from env at init)
    process.env.NODE_ENV = 'production';

    fakeClaude = new FakeClaudeService();
    state = createFakeGithubState(prGetData(), prFilesData());
    const octokit = createFakeOctokit(state);
    const redis = new RedisService({
      getOrThrow: () => infra.redisUrl,
    } as unknown as ConfigService);

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(ClaudeService)
      .useValue(fakeClaude)
      .overrideProvider(GithubAuthService)
      .useValue(new FakeGithubAuthService(octokit))
      .overrideProvider(RedisService)
      .useValue(redis)
      .compile();

    app = moduleRef.createNestApplication({ rawBody: true });
    prisma = app.get(PrismaService);
    queue = app.get<Queue>(getQueueToken(REVIEW_QUEUE_NAME));
    await app.init();
  }, 240_000);

  afterAll(async () => {
    await app?.close();
    await infra?.stop();
  });

  it('cannot reach a real repo — GitHub auth is the fake, not the App client', () => {
    // Safety rail: the integration app always resolves the faked auth, so no test
    // can mint an installation token or post to a real repo by accident. The
    // env private key is a non-functional stub for the same reason.
    expect(app.get(GithubAuthService)).toBeInstanceOf(FakeGithubAuthService);
    expect(process.env.GITHUB_APP_PRIVATE_KEY).toContain('TEST');
  });

  it('runs webhook → queue → worker → engine → poster → persistence end to end', async () => {
    const res = await postWebhook(app, pullRequestWebhook(), 'delivery-flow-1');
    expect(res.status).toBe(204);

    const review = await pollReview({
      owner: OWNER,
      repo: REPO,
      prNumber: PR_NUMBER,
      headSha: HEAD_SHA,
    });

    // Persisted to Postgres with its finding.
    expect(review.status).toBe('completed');
    expect(review.outcome).toBe('request_changes');
    expect(review.findings).toHaveLength(1);
    expect(review.findings[0].filePath).toBe('src/calculator.ts');

    // The engine called Claude at least once (1 chunk × N personas, depending on
    // config). However many calls, the findings merge into a single review.
    expect(fakeClaude.calls.length).toBeGreaterThanOrEqual(1);

    // Poster posted exactly one review with one inline comment on the hunk line.
    expect(state.createdReviews).toHaveLength(1);
    const posted = state.createdReviews[0] as unknown as {
      event: string;
      comments: Array<{ path: string; line: number; side: string }>;
    };
    expect(posted.event).toBe('REQUEST_CHANGES');
    expect(posted.comments).toHaveLength(1);
    expect(posted.comments[0]).toMatchObject({ path: 'src/calculator.ts', line: 3, side: 'RIGHT' });
  });

  it('dedupes a replayed delivery — no second review is produced', async () => {
    // Fresh PR coordinates so the server-side "already reviewed this SHA" guard
    // isn't what stops the replay — we're isolating the webhook dedupe layer.
    const headSha = 'c'.repeat(40);
    state.pr = { ...prGetData(), number: 8, head: { sha: headSha, ref: 'feat/x' } };
    const body = pullRequestWebhook({
      pull_request: {
        number: 8,
        draft: false,
        head: { sha: headSha },
        base: { sha: 'b'.repeat(40) },
      },
    });

    await postWebhook(app, body, 'delivery-dedupe-1');
    await pollReview({ owner: OWNER, repo: REPO, prNumber: 8, headSha });

    const reviewsAfterFirst = state.createdReviews.length;
    const callsAfterFirst = fakeClaude.calls.length;

    // Replay the identical delivery id. The controller should claim→reject it.
    const replay = await postWebhook(app, body, 'delivery-dedupe-1');
    expect(replay.status).toBe(204);

    // Give any (incorrectly) enqueued job a chance to run, then assert nothing did.
    await sleep(1_500);
    expect(state.createdReviews).toHaveLength(reviewsAfterFirst);
    expect(fakeClaude.calls).toHaveLength(callsAfterFirst);
  });
});
