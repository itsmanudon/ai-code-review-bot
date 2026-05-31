import { Test } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { RedisService } from '../../redis/redis.service';
import { GuardrailsService } from './guardrails.service';

interface FakePipeline {
  incrby: jest.Mock;
  expire: jest.Mock;
  exec: jest.Mock;
}

class FakeRedis {
  private store = new Map<string, string>();

  async get(key: string): Promise<string | null> {
    return this.store.get(key) ?? null;
  }

  async mget(...keys: string[]): Promise<Array<string | null>> {
    return keys.map((k) => this.store.get(k) ?? null);
  }

  async incrby(key: string, by: number): Promise<number> {
    const next = Number(this.store.get(key) ?? '0') + by;
    this.store.set(key, String(next));
    return next;
  }

  async expire(_key: string, _ttl: number, _mode?: string): Promise<number> {
    return 1;
  }

  pipeline(): FakePipeline {
    const ops: Array<() => Promise<unknown>> = [];
    const pl: FakePipeline = {
      incrby: jest.fn((key: string, by: number) => {
        ops.push(() => this.incrby(key, by));
        return pl;
      }),
      expire: jest.fn((key: string, ttl: number, mode?: string) => {
        ops.push(() => this.expire(key, ttl, mode));
        return pl;
      }),
      exec: jest.fn(async () => {
        for (const op of ops) await op();
        return [];
      }),
    };
    return pl;
  }

  seed(key: string, value: string): void {
    this.store.set(key, value);
  }
}

async function build(opts: {
  maxReviews?: number;
  maxUsdDay?: number;
  maxUsdReview?: number;
  globalCap?: number;
}): Promise<{ svc: GuardrailsService; redis: FakeRedis }> {
  const redis = new FakeRedis();
  const moduleRef = await Test.createTestingModule({
    providers: [
      GuardrailsService,
      {
        provide: ConfigService,
        useValue: {
          get: jest.fn((key: string, def: unknown) => {
            const map: Record<string, unknown> = {
              MAX_REVIEWS_PER_INSTALLATION_PER_DAY: opts.maxReviews ?? 200,
              MAX_USD_PER_INSTALLATION_PER_DAY: opts.maxUsdDay ?? 20,
              MAX_USD_PER_REVIEW: opts.maxUsdReview ?? 0.5,
              GLOBAL_HOURLY_USD_CAP: opts.globalCap ?? 100,
            };
            return map[key] ?? def;
          }),
        },
      },
      { provide: RedisService, useValue: { client: redis } },
    ],
  }).compile();
  return { svc: moduleRef.get(GuardrailsService), redis };
}

const today = new Date().toISOString().slice(0, 10);
const installKey = (id: number, kind: 'reviews' | 'micro_usd') =>
  `guard:inst:${id}:${kind}:${today}`;

describe('GuardrailsService', () => {
  it('allows a fresh installation', async () => {
    const { svc } = await build({});
    const result = await svc.checkInstallation(1);
    expect(result.ok).toBe(true);
  });

  it('blocks when review count cap is reached', async () => {
    const { svc, redis } = await build({ maxReviews: 5 });
    redis.seed(installKey(1, 'reviews'), '5');
    const result = await svc.checkInstallation(1);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toMatch(/review cap/);
  });

  it('blocks when daily USD cap is reached', async () => {
    const { svc, redis } = await build({ maxUsdDay: 10 });
    redis.seed(installKey(1, 'micro_usd'), String(10 * 1_000_000));
    const result = await svc.checkInstallation(1);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toMatch(/spend cap/);
  });

  it('blocks new work when global hourly cap is reached', async () => {
    const { svc, redis } = await build({ globalCap: 50 });
    const now = new Date();
    const stamp = now.toISOString().slice(0, 13).replace('T', '-');
    redis.seed(`guard:global:micro_usd:${stamp}`, String(50 * 1_000_000));
    const result = await svc.checkInstallation(1);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toMatch(/Global hourly/);
  });

  it('checkPreflight rejects estimates above per-review ceiling', () => {
    return build({ maxUsdReview: 0.5 }).then(({ svc }) => {
      expect(svc.checkPreflight(0.49)).toEqual({ ok: true });
      const blocked = svc.checkPreflight(0.51);
      expect(blocked.ok).toBe(false);
      if (!blocked.ok) expect(blocked.reason).toMatch(/per-review ceiling/);
    });
  });

  it('record() increments all three counters', async () => {
    const { svc, redis } = await build({});
    await svc.record(7, 0.123456); // 123456 micro-USD
    expect(await redis.get(installKey(7, 'reviews'))).toBe('1');
    expect(await redis.get(installKey(7, 'micro_usd'))).toBe('123456');

    await svc.record(7, 0.000544);
    expect(await redis.get(installKey(7, 'reviews'))).toBe('2');
    expect(await redis.get(installKey(7, 'micro_usd'))).toBe('124000');
  });

  it('getInstallationSpendToday converts micro-USD back to dollars', async () => {
    const { svc, redis } = await build({});
    redis.seed(installKey(9, 'micro_usd'), String(7_500_000));
    expect(await svc.getInstallationSpendToday(9)).toBe(7.5);
  });
});
