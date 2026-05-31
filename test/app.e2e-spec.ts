import { Test } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
// supertest v7+ ships only a default export under modern type resolution;
// require() avoids the named-vs-default mismatch across resolution modes.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const request = require('supertest') as (app: unknown) => {
  get: (path: string) => {
    expect: (status: number) => Promise<{ body: { status: string; uptime: number } }>;
  };
};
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

    // Require AppModule AFTER env is set so ConfigModule.forRoot() reads the
    // container URLs (it reads process.env at module-load time).
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { AppModule } = require('../src/app.module');

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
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
