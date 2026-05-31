import { Test } from '@nestjs/testing';
import { ReviewOutcome, ReviewStatus } from '@prisma/client';
import { InstallationRepository } from '../../src/persistence/installation.repository';
import { PrismaService } from '../../src/persistence/prisma.service';
import { ReviewRepository } from '../../src/persistence/review.repository';
import { startInfra, dockerAvailable, TestInfra } from './support/containers';

/**
 * Exercises the persistence layer against a real Postgres (migrations + Prisma
 * + SQL), provisioned via testcontainers. Lives in the integration suite so the
 * unit `npm test` stays DB-free and fast; skipped automatically without Docker.
 */
const describeIntegration = dockerAvailable() ? describe : describe.skip;

describeIntegration('ReviewRepository (Postgres, integration)', () => {
  let infra: TestInfra;
  let prisma: PrismaService;
  let reviews: ReviewRepository;
  let installations: InstallationRepository;

  beforeAll(async () => {
    infra = await startInfra();
    process.env.DATABASE_URL = infra.databaseUrl; // PrismaService reads this on $connect

    const moduleRef = await Test.createTestingModule({
      providers: [PrismaService, ReviewRepository, InstallationRepository],
    }).compile();
    prisma = moduleRef.get(PrismaService);
    reviews = moduleRef.get(ReviewRepository);
    installations = moduleRef.get(InstallationRepository);
    await prisma.$connect();
  }, 240_000);

  afterAll(async () => {
    await prisma?.$disconnect();
    await infra?.stop();
  });

  beforeEach(async () => {
    // Wipe tables in dependency order; CASCADE on Finding handles its rows.
    await prisma.findingFeedback.deleteMany();
    await prisma.finding.deleteMany();
    await prisma.review.deleteMany();
    await prisma.installation.deleteMany();
  });

  const coords = () => ({
    installationId: BigInt(99),
    owner: 'acme',
    repo: 'app',
    prNumber: 7,
    headSha: 'h'.repeat(40),
  });

  it('createPending is idempotent across same coordinates (BullMQ retries)', async () => {
    await installations.ensure(BigInt(99), 'acme');

    const a = await reviews.createPending({
      ...coords(),
      promptVersion: 'v1.0.0',
      model: 'claude-sonnet-4-6',
      personas: ['generalist'],
    });
    const b = await reviews.createPending({
      ...coords(),
      promptVersion: 'v1.0.1',
      model: 'claude-sonnet-4-6',
      personas: ['security', 'maintainability'],
    });

    expect(b.id).toBe(a.id);
    expect(b.promptVersion).toBe('v1.0.1');
    expect(b.personas).toEqual(['security', 'maintainability']);
  });

  it('findExistingCompleted ignores non-completed rows', async () => {
    await installations.ensure(BigInt(99), 'acme');
    const row = await reviews.createPending({
      ...coords(),
      promptVersion: 'v1',
      model: 'm',
      personas: [],
    });
    await reviews.markRunning(row.id);

    expect(await reviews.findExistingCompleted(coords())).toBeNull();

    await reviews.markCompleted({
      reviewId: row.id,
      outcome: ReviewOutcome.comment,
      costUsd: 0.01,
      inputTokens: 100,
      outputTokens: 50,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      findings: [],
    });

    const found = await reviews.findExistingCompleted(coords());
    expect(found?.id).toBe(row.id);
  });

  it('markCompleted persists findings transactionally', async () => {
    await installations.ensure(BigInt(99), 'acme');
    const row = await reviews.createPending({
      ...coords(),
      promptVersion: 'v1',
      model: 'm',
      personas: [],
    });

    await reviews.markCompleted({
      reviewId: row.id,
      outcome: ReviewOutcome.request_changes,
      costUsd: 0.012345,
      inputTokens: 200,
      outputTokens: 100,
      cacheReadTokens: 50,
      cacheWriteTokens: 10,
      githubReviewId: BigInt(555),
      findings: [
        {
          filePath: 'src/auth.ts',
          lineNumber: 17,
          severity: 'blocker',
          category: 'security',
          persona: 'security',
          message: 'Auth bypass',
        },
        {
          filePath: 'src/feed.ts',
          lineNumber: 4,
          severity: 'nit',
          category: 'maintainability',
          message: 'Rename foo',
        },
      ],
    });

    const reloaded = await reviews.findByCoordinates(coords());
    expect(reloaded?.status).toBe(ReviewStatus.completed);
    expect(reloaded?.outcome).toBe(ReviewOutcome.request_changes);
    expect(reloaded?.githubReviewId).toBe(BigInt(555));
    expect(reloaded?.findings).toHaveLength(2);
    expect(reloaded?.findings.find((f) => f.filePath === 'src/auth.ts')?.persona).toBe('security');
  });

  it('markCompleted is re-runnable (replaces findings on second call)', async () => {
    await installations.ensure(BigInt(99), 'acme');
    const row = await reviews.createPending({
      ...coords(),
      promptVersion: 'v1',
      model: 'm',
      personas: [],
    });
    const baseInput = {
      reviewId: row.id,
      outcome: ReviewOutcome.comment,
      costUsd: 0.01,
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
    };
    await reviews.markCompleted({
      ...baseInput,
      findings: [
        {
          filePath: 'a.ts',
          lineNumber: 1,
          severity: 'nit',
          category: 'docs',
          message: 'first',
        },
      ],
    });
    await reviews.markCompleted({
      ...baseInput,
      findings: [
        {
          filePath: 'b.ts',
          lineNumber: 2,
          severity: 'concern',
          category: 'bug',
          message: 'second',
        },
      ],
    });
    const reloaded = await reviews.findByCoordinates(coords());
    expect(reloaded?.findings).toHaveLength(1);
    expect(reloaded?.findings[0].filePath).toBe('b.ts');
  });

  it('markFailed records the reason', async () => {
    await installations.ensure(BigInt(99), 'acme');
    const row = await reviews.createPending({
      ...coords(),
      promptVersion: 'v1',
      model: 'm',
      personas: [],
    });
    await reviews.markFailed(row.id, 'Anthropic overloaded after 3 retries');
    const reloaded = await reviews.findByCoordinates(coords());
    expect(reloaded?.status).toBe(ReviewStatus.failed);
    expect(reloaded?.failureReason).toMatch(/Anthropic overloaded/);
  });

  it('spendByDay aggregates per-day USD spend', async () => {
    await installations.ensure(BigInt(99), 'acme');

    // Three reviews on the same day; one on a different SHA.
    const seedReview = async (headSha: string, costUsd: number) => {
      const row = await reviews.createPending({
        ...coords(),
        headSha,
        promptVersion: 'v1',
        model: 'm',
        personas: [],
      });
      await reviews.markCompleted({
        reviewId: row.id,
        outcome: ReviewOutcome.comment,
        costUsd,
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        findings: [],
      });
    };

    await seedReview('a'.repeat(40), 0.05);
    await seedReview('b'.repeat(40), 0.1);
    await seedReview('c'.repeat(40), 0.025);

    const spend = await reviews.spendByDay(BigInt(99));
    expect(spend.length).toBeGreaterThan(0);
    expect(spend[0].totalUsd).toBeCloseTo(0.175, 4);
    expect(spend[0].reviewCount).toBe(3);
  });
});
