import { Test } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { INestApplication } from '@nestjs/common';
// supertest v7+ ships only a default export under modern type resolution;
// require() avoids the named-vs-default mismatch across resolution modes.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const request = require('supertest') as (app: unknown) => {
  get: (path: string) => {
    expect: (status: number) => Promise<{ body: { status: string; uptime: number } }>;
  };
};
import { AppModule } from '../src/app.module';
import { RedisService } from '../src/redis/redis.service';
import { startInfra, dockerAvailable, TestInfra } from './integration/support/containers';

// Booting AppModule connects PrismaService + Redis, so this needs real infra.
// Skipped automatically without Docker so the unit run stays self-contained.
const describeE2E = dockerAvailable() ? describe : describe.skip;

describeE2E('AppModule (e2e)', () => {
  let infra: TestInfra;
  let app: INestApplication;

  beforeAll(async () => {
    infra = await startInfra();
    process.env.DATABASE_URL = infra.databaseUrl;
    process.env.REDIS_URL = infra.redisUrl;
    process.env.NODE_ENV = 'production'; // JSON logs; no pino-pretty worker thread

    // ConfigModule froze REDIS_URL at import time, so bind RedisService to the
    // container explicitly (see review-flow.integration-spec for the full note).
    const redis = new RedisService({
      getOrThrow: () => infra.redisUrl,
    } as unknown as ConfigService);

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(RedisService)
      .useValue(redis)
      .compile();
    app = moduleRef.createNestApplication();
    await app.init();
  }, 240_000);

  afterAll(async () => {
    await app?.close();
    await infra?.stop();
  });

  it('GET /health returns 200 with ok status', async () => {
    const res = await request(app.getHttpServer()).get('/health').expect(200);
    expect(res.body.status).toBe('ok');
    expect(typeof res.body.uptime).toBe('number');
  });
});
