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
import { AppModule } from '../src/app.module';

describe('AppModule (e2e)', () => {
  let app: INestApplication;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it('GET /health returns 200 with ok status', async () => {
    const res = await request(app.getHttpServer()).get('/health').expect(200);
    expect(res.body.status).toBe('ok');
    expect(typeof res.body.uptime).toBe('number');
  });
});
